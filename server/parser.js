// Rule-based parser for spoken consultations in Hinglish, Marathi and English
// (Roman script and Devanagari). Always available: it is the no-key path and the LLM fallback.
//
// parseDoctor(text, ctx)  -> ordered list of actions (add/remove/update medicine, vitals, tests, ...)
// parsePatient(text)      -> complaint with symptoms, duration and an English summary
// parseYesNo(text)        -> 'yes' | 'no' | null (consent)
// detectLanguage(text)    -> 'mr' | 'hi' | 'en'
import { normalize, numberize, phraseRe, prefixRe, hasPhrase, titleCase, DEVANAGARI } from './text.js';
import { findDrugMentions, getDrug } from './drugs.js';

const W = '[\\p{L}\\p{M}\\p{N}]';
const LB = `(?<!${W})`;
const RB = `(?!${W})`;
const alt = (xs) => [...xs].sort((a, b) => b.length - a.length).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*')).join('|');

/** Blank out a match (keeps indices stable for later regexes). */
function cut(s, m) {
  return s.slice(0, m.index) + ' '.repeat(m[0].length) + s.slice(m.index + m[0].length);
}
function takeRe(s, re) {
  const m = re.exec(s);
  return m ? [m, cut(s, m)] : [null, s];
}

// ---------- vocabulary ----------
const FOOD_AFTER = ['khaane ke baad', 'khane ke baad', 'khana khane ke baad', 'khaana khaane ke baad', 'khaane ke bad', 'khane ke bad',
  'jevnanantar', 'jevna nantar', 'jevan nantar', 'jevanantar', 'jevnachya nantar', 'जेवणानंतर', 'जेवणा नंतर', 'जेवणाच्या नंतर', 'जेवल्यानंतर',
  'खाने के बाद', 'खाना खाने के बाद', 'after food', 'after meals', 'after meal', 'after eating', 'nashte ke baad', 'nashta ke baad', 'नाश्त्यानंतर'];
const FOOD_BEFORE = ['khaane se pehle', 'khane se pehle', 'khaane se pahle', 'khane se pahle', 'khaane ke pehle', 'jevnapurvi', 'jevna purvi',
  'jevanapurvi', 'jevna aadhi', 'jevnaadhi', 'jevnachya aadhi', 'khaali pet', 'khali pet', 'upashi poti', 'upashipoti', 'upashi pot',
  'जेवणापूर्वी', 'जेवणाआधी', 'जेवणाच्या आधी', 'उपाशीपोटी', 'उपाशी पोटी', 'खाने से पहले', 'खाली पेट', 'empty stomach', 'before food',
  'before meals', 'before meal', 'before breakfast', 'nashte se pehle'];

const COUNT_UNITS = ['baar', 'bar', 'vela', 'vel', 'veli', 'velā', 'times', 'time', 'dafa', 'daphe', 'बार', 'वेळा', 'वेळ', 'वेळी', 'वेला', 'वेल', 'वेले', 'दफा', 'दफ़ा'];
const WEEKLY = ['hafte mein 1 baar', 'hafte me 1 baar', 'hafte main 1 baar', 'hafte mein 1 bar', 'hafte me 1 bar', 'hafte mein 1 din',
  'week mein 1 baar', 'aathvadyatun ekda', 'aathavdyatun ekda', 'athvadyatun ekda', 'aathvadyatun 1 da', 'aathvadyatun 1 vela',
  'आठवड्यातून एकदा', 'आठवड्यातून 1 वेळा', 'आठवड्यातून 1 दा', 'हफ्ते में 1 बार', 'हफ़्ते में 1 बार', 'हफ्ते मे 1 बार', 'weekly', 'once a week',
  '1 time a week', 'once weekly', 'har hafte', 'dar aathvadyala', 'दर आठवड्याला', 'हर हफ्ते'];
const SOS = ['zarurat pade toh', 'zarurat pade to', 'zaroorat pade toh', 'zaroorat pade to', 'jarurat pade toh', 'jarurat pade to', 'zarurat ho toh',
  'zarurat ho to', 'zaroorat ho to', 'जरूरत पड़े तो', 'ज़रूरत पड़े तो', 'जरुरत पडे तो', 'jarurat padli tar', 'garaj padel tar', 'गरज पडली तर',
  'zarurat pe', 'zaroorat pe', 'zarurat par', 'zaroorat par', 'zarurat padne par', 'zaroorat padne par', 'jarurat pe', 'jarurat padne par',
  'garaj lagli tar', 'garaj asel tar', 'garaj padli tar', 'garaj lagel tevha', 'गरज लागली तर', 'गरज असेल तर', 'ज़रूरत पड़ने पर', 'जरूरत पड़ने पर',
  'ज़रूरत पे', 'जरूरत पे', 'जरूरत पर', 'sos', 'as needed', 'if needed', 'when needed', 'when required', 'prn', 'dard hone par', 'dard ho to',
  'taap aala tar', 'bukhar aaye to', 'bukhaar aaye to', 'ताप आला तर', 'बुखार आए तो'];
const ABBREV = { od: '1-0-0', bd: '1-0-1', bid: '1-0-1', tds: '1-1-1', tid: '1-1-1', qid: '1-1-1-1', hs: '0-0-1' };
const ENGLISH_FREQ = [
  [['once daily', 'once a day', 'daily once', 'roz 1', 'rozana 1', 'दररोज 1', 'रोज 1'], '1-0-0'],
  [['twice daily', 'twice a day', 'twice'], '1-0-1'],
  [['thrice daily', 'thrice a day', 'thrice'], '1-1-1'],
  [['ekda', 'एकदा', 'once'], '1-0-0'],
  [['donda', 'दोनदा'], '1-0-1'],
  [['tinda', 'तीनदा', 'teenda'], '1-1-1'],
];
const SLOT_WORDS = {
  morning: ['subah', 'subha', 'subeh', 'sakali', 'sakaali', 'sakal', 'सुबह', 'सकाळी', 'सकाळ', 'morning', 'in the morning'],
  afternoon: ['dopahar', 'dopehar', 'dupari', 'dupaari', 'dupar', 'दोपहर', 'दुपारी', 'दुपार', 'afternoon', 'lunch'],
  night: ['raat', 'raat ko', 'ratri', 'ratree', 'raatri', 'raatree', 'rathri', 'रात', 'रात्री', 'रात्रि', 'रात को', 'night', 'at night', 'bedtime', 'sone se pehle',
    'zoptana', 'झोपताना', 'shaam', 'sham', 'शाम', 'sandhyakali', 'sandhyakal', 'संध्याकाळी', 'संध्याकाळ', 'evening'],
};

const DAY_UNITS = ['din', 'dino', 'dinon', 'days', 'day', 'divas', 'diwas', 'divsanni', 'divasanni', 'divsan', 'divasan', 'divsa', 'दिन', 'दिनों', 'दिवस', 'दिवसांनी', 'दिवसां', 'दिवसानी', 'दिवसाने'];
const WEEK_UNITS = ['hafte', 'hafta', 'haftey', 'hafton', 'week', 'weeks', 'aathavde', 'aathavda', 'aathvade', 'aathvada', 'aathvadyani', 'हफ्ते', 'हफ़्ते', 'हफ्ता', 'आठवडे', 'आठवडा', 'आठवड्यांनी'];
const MONTH_UNITS = ['mahina', 'mahine', 'mahino', 'mahinon', 'month', 'months', 'mahinyani', 'mahinyanni', 'महिना', 'महिने', 'महीने', 'महीना', 'महिन्यांनी'];

// "din mein" / "दिन में" means "per day", not a duration.
const PER_DAY = '(?!\\s*(?:mein|me|main|mai|में|मे|madhye|madhe|मध्ये|bhar|भर)(?![\\p{L}\\p{M}]))';
const reDays = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:${alt(DAY_UNITS)})(?:pasun|se)?${RB}${PER_DAY}`, 'iu');
const reWeeks = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:${alt(WEEK_UNITS)})${RB}`, 'iu');
const reMonths = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:${alt(MONTH_UNITS)})${RB}`, 'iu');

const REMOVE_CUES = ['remove the', 'stop the', 'discontinue', 'nahi chahiye', 'nahin chahiye', 'नहीं चाहिए', 'hatao', 'hata do', 'hatado', 'hata dijiye', 'hatayein', 'hatava', 'hatwa', 'hatva', 'kadha', 'kadhun taka', 'kadhun tak',
  'band karo', 'band kara', 'band kar do', 'remove', 'delete', 'cancel', 'nako', 'mat do', 'mat dena', 'nikalo', 'nikal do', 'stop',
  'हटाओ', 'हटा दो', 'काढा', 'काढून टाका', 'बंद करो', 'बंद करा', 'नको', 'निकालो'];

const TEST_DICT = [
  { name: 'CBC', phrases: ['cbc', 'complete blood count', 'blood count', 'सीबीसी', 'हिमोग्राम', 'hemogram', 'haemogram'], strong: true },
  { name: 'HbA1c', phrases: ['hba1c', 'hb a1c', 'a1c', 'glycated', 'एचबीए1सी'], strong: true },
  { name: 'Blood sugar (fasting)', phrases: ['fasting sugar', 'fbs', 'fasting blood sugar', 'उपाशीपोटी शुगर'] },
  { name: 'Blood sugar (PP)', phrases: ['pp sugar', 'ppbs', 'post prandial', 'postprandial'] },
  { name: 'Blood sugar (fasting and PP)', phrases: ['sugar', 'blood sugar', 'शुगर', 'साखर'] },
  { name: 'Lipid profile', phrases: ['lipid profile', 'lipid', 'cholesterol', 'लिपिड', 'लिपिड प्रोफाइल', 'कोलेस्ट्रॉल'], strong: true },
  { name: 'LFT', phrases: ['lft', 'liver function', 'liver test', 'एलएफटी'], strong: true },
  { name: 'KFT', phrases: ['kft', 'rft', 'kidney function', 'renal function', 'creatinine', 'केएफटी', 'क्रिएटिनिन'], strong: true },
  { name: 'TSH', phrases: ['tsh', 'thyroid test', 'thyroid profile', 'टीएसएच', 'थायरॉईड', 'थायराइड'], strong: true },
  { name: 'Vitamin D', phrases: ['vitamin d', 'vit d', 'vitamin d3 level', 'विटामिन डी', 'व्हिटॅमिन डी', 'विटॅमिन डी'], strong: false },
  { name: 'Vitamin B12', phrases: ['vitamin b12', 'b12', 'बी12'], strong: false },
  { name: 'Urine routine', phrases: ['urine routine', 'urine test', 'urine r m', 'urine examination', 'peshab ki jaanch', 'laghvi tapasni', 'लघवी तपासणी', 'पेशाब की जांच', 'यूरिन टेस्ट'], strong: true },
  { name: 'Chest X-ray', phrases: ['chest x ray', 'chest xray', 'x ray', 'xray', 'एक्स रे', 'एक्सरे'], strong: true },
  { name: 'ECG', phrases: ['ecg', 'ekg', 'ईसीजी'], strong: true },
  { name: 'Dengue NS1', phrases: ['dengue ns1', 'ns1', 'dengue test', 'डेंग्यू'], strong: true },
  { name: 'Malaria test', phrases: ['malaria', 'mp test', 'मलेरिया'], strong: true },
  { name: 'Widal', phrases: ['widal', 'typhoid test', 'विडाल'], strong: true },
  { name: 'Haemoglobin', phrases: ['haemoglobin', 'hemoglobin', 'hb test', 'हिमोग्लोबिन'], strong: true },
  { name: 'ESR', phrases: ['esr', 'ईएसआर'], strong: true },
  { name: 'CRP', phrases: ['crp', 'c reactive protein', 'सीआरपी'], strong: true },
];
const TEST_CUES = ['test', 'tests', 'likho', 'likh do', 'likha', 'karao', 'karwao', 'karva', 'karwa', 'karwa lo', 'karva lo', 'karvao', 'karvun ghya', 'jaanch', 'janch', 'tapasni',
  'tapasa', 'check', 'order', 'chachni', 'chachani', 'चाचणी', 'तपासणी', 'जांच', 'टेस्ट', 'करवा', 'करवून घ्या', 'लिखो'];

const SPECIALTIES = [
  ['Orthopaedics', ['orthopaedic', 'orthopedic', 'orthopaedics', 'orthopedics', 'ortho', 'haddi', 'haddiyon', 'हाडांचे', 'हड्डी', 'ऑर्थोपेडिक', 'ऑर्थो', 'आर्थोपेडिक']],
  ['Cardiology', ['cardiology', 'cardiologist', 'cardio', 'heart specialist', 'hriday', 'दिल', 'हृदय', 'कार्डिओलॉजिस्ट', 'कार्डियो']],
  ['ENT', ['ent', 'kaan naak gala', 'नाक कान घसा', 'कान नाक गला']],
  ['Ophthalmology', ['eye', 'eyes', 'ophthalmology', 'ophthalmologist', 'aankh', 'dola', 'डोळ्यांचे', 'आंख', 'नेत्र']],
  ['Dermatology', ['skin', 'derma', 'dermatology', 'dermatologist', 'twacha', 'त्वचा', 'स्किन']],
  ['Obstetrics & Gynaecology', ['gynaec', 'gynaecology', 'gynecology', 'gynae', 'gyne', 'stree rog', 'स्त्रीरोग']],
  ['Neurology', ['neuro', 'neurology', 'neurologist', 'न्यूरो']],
  ['Pulmonology', ['chest specialist', 'pulmonology', 'pulmonologist', 'chest physician']],
  ['Nephrology', ['nephro', 'nephrology', 'kidney specialist']],
  ['Urology', ['urology', 'urologist']],
  ['Gastroenterology', ['gastro', 'gastroenterology', 'gastroenterologist']],
  ['Psychiatry', ['psychiatry', 'psychiatrist']],
  ['Endocrinology', ['endocrinology', 'endocrinologist', 'endo']],
  ['Physiotherapy', ['physio', 'physiotherapy', 'physiotherapist', 'फिजिओ']],
  ['General Surgery', ['surgeon', 'surgery', 'सर्जन']],
  ['Dentistry', ['dentist', 'dental', 'daant', 'दात', 'दांत']],
  ['Paediatrics', ['paediatric', 'pediatric', 'paediatrician', 'pediatrician', 'child specialist', 'बालरोग']],
];

const FINDINGS = [
  [['gala laal', 'gala lal', 'gala laal hai', 'ghasa laal', 'ghasa lal', 'throat red', 'throat congested', 'गळा लाल', 'गला लाल', 'घसा लाल'], 'Throat congested (red)'],
  [['chest clear', 'chhati saaf', 'छाती साफ'], 'Chest clear'],
  [['wheeze', 'wheezing', 'ghargharahat'], 'Wheeze'],
  [['tonsils badhe', 'tonsils enlarged', 'tonsil swollen', 'tonsils sujle'], 'Tonsils enlarged'],
  [['abdomen soft', 'pet naram'], 'Abdomen soft'],
  [['epigastric tenderness', 'pet dabane par dard'], 'Epigastric tenderness'],
  [['knee swelling', 'gudghyala suj', 'ghutne mein sujan', 'गुडघ्याला सूज'], 'Knee swelling'],
  [['crepitus'], 'Crepitus'],
  [['dehydration', 'paani ki kami', 'dehydrated'], 'Dehydration'],
];

const DIAGNOSES = [
  [['viral fever', 'viral'], 'Viral fever'],
  [['urti', 'upper respiratory infection', 'upper respiratory tract infection'], 'Upper respiratory tract infection'],
  [['pharyngitis', 'throat infection', 'gale ka infection', 'ghasyacha infection'], 'Pharyngitis'],
  [['gastritis', 'acidity'], 'Acidity / gastritis'],
  [['uti', 'urine infection', 'urinary tract infection'], 'Urinary tract infection'],
  [['gastroenteritis', 'loose motion', 'pet kharab'], 'Acute gastroenteritis'],
  [['migraine'], 'Migraine'],
  [['allergic rhinitis'], 'Allergic rhinitis'],
  [['osteoarthritis', 'knee arthritis'], 'Osteoarthritis'],
  [['typhoid'], 'Typhoid fever'],
  [['dengue'], 'Dengue fever'],
];
const DIAGNOSIS_CUES = ['diagnosis', 'nidan', 'निदान', 'dx', 'lagta hai', 'lag raha hai', 'vatat aahe', 'vatata', 'वाटतं', 'वाटते', 'लगता है', 'case hai', 'case aahe'];

const ADVICE = [
  [['paani zyada piyo', 'paani jyada piyo', 'pani zyada piyo', 'zyada paani piyo', 'jyada pani piyo', 'paani zyada pijiye', 'bharpur paani pya',
    'bharpur pani pya', 'bhurpur paani pya', 'bharpoor paani', 'भरपूर पाणी प्या', 'पानी ज्यादा पियो', 'ज़्यादा पानी पियो', 'drink more water',
    'drink plenty of water', 'plenty of fluids', 'paani khoob piyo'], 'Drink plenty of water'],
  [['smoking kam karo', 'smoking kam kijiye', 'cigarette kam karo', 'sigarette kam karo', 'reduce smoking', 'smoking kami kara'], 'Reduce smoking'],
  [['smoking band karo', 'smoking chhodo', 'cigarette band karo', 'stop smoking', 'quit smoking', 'smoking band kara', 'धूम्रपान बंद करा'], 'Stop smoking'],
  [['raat ko late mat khao', 'raat ko der se mat khao', 'late night mat khao', 'raatri ushira jevu naka', 'ratri ushira jevu naka', 'avoid late dinner',
    'avoid late night meals', 'raat ko late khana mat khao'], 'Avoid late-night meals'],
  [['aaram karo', 'aaram kijiye', 'aaram kara', 'aram kara', 'aaram karna', 'आराम करा', 'आराम करो', 'take rest', 'rest karo'], 'Rest'],
  [['teekha mat khao', 'spicy mat khao', 'mirchi kam', 'tikhat khau naka', 'tikhat kami', 'avoid spicy food', 'तिखट खाऊ नका'], 'Avoid spicy food'],
  [['tel wala kam', 'oily mat khao', 'tela kam', 'tel kami', 'avoid oily food', 'तेलकट खाऊ नका'], 'Avoid oily food'],
  [['namak kam', 'meeth kami', 'mith kami', 'reduce salt', 'मीठ कमी', 'नमक कम'], 'Reduce salt'],
  [['meetha kam', 'sakhar kami', 'sugar kam karo', 'god kami', 'reduce sugar', 'गोड कमी', 'मीठा कम'], 'Reduce sugar and sweets'],
  [['roz chalo', 'walk karo', 'roz walk', 'chalayla ja', 'roj chala', 'daily walk', 'चालायला जा'], 'Walk daily'],
  [['garam paani se gargle', 'gargle karo', 'gulla kara', 'gargles', 'गुळण्या करा', 'गरारे करो'], 'Warm salt-water gargles'],
  [['bhaap lo', 'vafara ghya', 'steam lo', 'steam inhalation', 'वाफ घ्या', 'भाप लो'], 'Steam inhalation'],
  [['seedhi kam chadho', 'jina kami chadha', 'avoid stairs', 'जिना कमी चढा'], 'Avoid climbing stairs where possible'],
  [['khana mat chhodo', 'meals skip mat karo', 'jevan chukavu naka', 'do not skip meals'], 'Do not skip meals'],
];
const ADVICE_CUES = ['karo', 'kara', 'kijiye', 'mat', 'naka', 'piyo', 'pya', 'pijiye', 'lo', 'ghya', 'avoid', 'khao', 'khaa', 'chalo',
  'band', 'chhodo', 'kam', 'kami', 'करा', 'करो', 'नका', 'मत', 'प्या', 'पियो', 'घ्या', 'लो'];

const COMMANDS = [
  { name: 'next_patient', contains: true, phrases: ['agla patient', 'agle patient', 'agla mareez', 'next patient', 'अगला पेशेंट', 'अगला मरीज', 'अगला पेशंट', 'पुढचा रुग्ण', 'पुढचा पेशंट', 'pudhcha patient', 'pudhacha patient', 'pudhcha rugna', 'pudhcha rugn'] },
  { name: 'day_summary', contains: true, phrases: ['aaj ka summary', 'aaj ki summary', 'aajka summary', 'aajcha saransh', 'aajcha summary', 'आजचा सारांश', 'आज का सारांश', 'आज की समरी', "today's summary", 'todays summary', 'day summary', 'end of day summary', 'din ka summary'] },
  { name: 'build_draft', contains: true, phrases: ['prescription banao', 'prescription bana do', 'prescription banaiye', 'prescription banva', 'prescription banava', 'prescription bana', 'प्रिस्क्रिप्शन बनाओ', 'प्रिस्क्रिप्शन बनवा', 'प्रिस्क्रिप्शन बना दो', 'make prescription', 'make the prescription', 'draft banao', 'rx banao', 'parcha banao', 'parchi banao'] },
  { name: 'print', contains: true, phrases: ['print karo', 'print kara', 'print kar do', 'print nikalo', 'प्रिंट करो', 'प्रिंट करा', 'print it', 'print'] },
  { name: 'send', contains: true, phrases: ['whatsapp karo', 'whatsapp bhejo', 'whatsapp pe bhejo', 'whatsapp par bhejo', 'bhej do', 'bhejo', 'send karo', 'send it', 'send', 'पाठवा', 'पाठवून द्या', 'भेजो', 'भेज दो', 'व्हॉट्सॲप करा', 'व्हाट्सएप करो'] },
  { name: 'download_pdf', contains: true, phrases: ['pdf download karo', 'pdf download', 'pdf banao', 'pdf banava', 'pdf do', 'download karo', 'download pdf', 'pdf', 'पीडीएफ'] },
  { name: 'approve', phrases: ['theek hai', 'thik hai', 'thik he', 'theek he', 'ठीक है', 'ठीक आहे', 'theek aahe', 'thik aahe', 'thik ahe', 'approve', 'approved', 'approve karo', 'approve kara', 'sahi hai', 'barobar aahe', 'barobar', 'बरोबर आहे', 'बरोबर', 'confirm', 'confirmed', 'sab theek hai', 'all good', 'ok approve',
    // Explicit forms: with automatic speakers a bare "theek hai" never acts (patients say it too).
    'prescription theek hai', 'prescription thik hai', 'prescription theek aahe', 'prescription barobar aahe', 'prescription approve', 'prescription approve karo', 'prescription confirm', 'prescription confirm karo', 'prescription final', 'prescription final karo', 'प्रिस्क्रिप्शन ठीक है', 'प्रिस्क्रिप्शन ठीक आहे'] },
  { name: 'repeat_readback', phrases: ['phir se bolo', 'fir se bolo', 'phir se', 'fir se', 'phirse bolo', 'dobara bolo', 'dubara bolo', 'parat sanga', 'punha sanga', 'पुन्हा सांगा', 'परत सांगा', 'फिर से बोलो', 'दोबारा बोलो', 'repeat', 'repeat karo', 'say again', 'read again'] },
  { name: 'move_to_patient', phrases: ['ye patient ne kaha tha', 'yeh patient ne kaha tha', 'ye patient ne bola', 'ye patient ne bola tha', 'ye patient ka tha', 'he patient bolle', 'he patient ne sangitla', 'he patient che hota', 'हे पेशंटने सांगितलं', 'हे पेशंटने सांगितले', 'ये पेशेंट ने कहा था', 'ये मरीज ने कहा था', 'patient said that', 'that was the patient', 'the patient said that'] },
  { name: 'read_back', contains: true, phrases: ['read back', 'readback', 'padh ke sunao', 'vachun dakhva', 'वाचून दाखवा', 'पढ़ कर सुनाओ'] },
  { name: 'set_language', contains: true, phrases: [] }, // handled by matchLanguageCommand()
  { name: 'export_record', contains: true, phrases: ['mera record bhejo', 'mera record bhej do', 'maza record pathva', 'majha record pathva', 'माझा रेकॉर्ड पाठवा', 'मेरा रिकॉर्ड भेजो', 'send my record'] },
];
const FILLERS = ['haan', 'han', 'ha', 'ok', 'okay', 'chalo', 'chala', 'please', 'ji', 'achha', 'accha', 'acha', 'bas', 'ab', 'aata', 'ata', 'now', 'so', 'toh', 'to', 'aur', 'and', 'doctor', 'हां', 'चला', 'चलो', 'अब', 'आता', 'जी'];

const WORD_TEMPLATE = ['template', 'templet', 'templete', 'टेम्पलेट', 'टेम्प्लेट', 'टेंप्लेट'];
const REPEAT_WORDS = {
  which: ['pichli', 'pichhli', 'pichle', 'pichhle', 'purani', 'purana', 'same', 'wahi', 'wohi', 'vahi', 'maagchi', 'magchi', 'aadhichi', 'regular', 'current', 'previous', 'old', 'chalu', 'मागची', 'आधीची', 'पिछली', 'पुरानी', 'वही'],
  med: ['dawai', 'davai', 'dawa', 'dava', 'dawaiyan', 'dawaiyaan', 'aushadh', 'aushadha', 'aushadhe', 'aushadhan', 'goli', 'golya', 'medicine', 'medicines', 'meds', 'दवाई', 'दवा', 'दवाइयां', 'औषध', 'औषधं', 'औषधे', 'गोळ्या'],
  verb: ['continue', 'chalu', 'jari', 'repeat', 'chalne do', 'chalu theva', 'जारी', 'चालू', 'कंटिन्यू'],
};

// ---------- helpers ----------
export function splitSentences(text) {
  return String(text ?? '')
    .split(/(?:[!?।\n]+|\.(?!\d)|(?<!\d)\.)+/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

function durationDays(s) {
  let m = reMonths.exec(s);
  if (m) return { days: Math.round(Number(m[1]) * 30), match: m };
  m = reWeeks.exec(s);
  if (m) return { days: Math.round(Number(m[1]) * 7), match: m };
  m = reDays.exec(s);
  if (m) return { days: Math.round(Number(m[1])), match: m };
  return null;
}

const reFoodAfter = phraseRe(FOOD_AFTER, 'iu');
const reFoodBefore = phraseRe(FOOD_BEFORE, 'iu');
const reWeekly = phraseRe(WEEKLY, 'iu');
const reSOS = phraseRe(SOS, 'iu');
const reCount = new RegExp(`${LB}(\\d)\\s*(?:${alt(COUNT_UNITS)})${RB}`, 'iu');
const rePattern = /(?<![\d-])([0-9½]|1\/2)\s*-\s*([0-9½]|1\/2)\s*-\s*([0-9½]|1\/2)(?:\s*-\s*([0-9½]|1\/2))?(?![\d-])/u;
const reAbbrev = new RegExp(`${LB}(od|bd|bid|tds|tid|qid|hs)${RB}`, 'iu');
const ENGLISH_FREQ_RE = ENGLISH_FREQ.map(([ps, pat]) => [phraseRe(ps, 'iu'), pat]);
const SLOT_RE = Object.fromEntries(Object.entries(SLOT_WORDS).map(([k, v]) => [k, phraseRe(v, 'iu')]));
const COUNT_TO_PATTERN = { 1: '1-0-0', 2: '1-0-1', 3: '1-1-1', 4: '1-1-1-1' };

/** Extract frequency from a numberized clause. Returns [pattern|null, rest]. */
export function extractFrequency(s) {
  let m;
  [m, s] = takeRe(s, rePattern);
  if (m) return [[m[1], m[2], m[3], m[4]].filter((x) => x !== undefined).map((x) => (x === '1/2' ? '½' : x)).join('-'), s];
  [m, s] = takeRe(s, reWeekly);
  if (m) return ['Weekly', s];
  [m, s] = takeRe(s, reSOS);
  if (m) return ['SOS', s];

  let count = null;
  [m, s] = takeRe(s, reCount);
  if (m) count = Number(m[1]);
  if (count === null) {
    for (const [re, pat] of ENGLISH_FREQ_RE) {
      const [mm, rest] = takeRe(s, re);
      if (mm) {
        count = { '1-0-0': 1, '1-0-1': 2, '1-1-1': 3 }[pat];
        s = rest;
        break;
      }
    }
  }
  // Time-of-day words: "subah-shaam" -> 1-0-1, "raat ko" -> 0-0-1, "subah khaali pet" -> 1-0-0.
  const slots = { morning: 0, afternoon: 0, night: 0 };
  for (const k of Object.keys(slots)) {
    const re = new RegExp(SLOT_RE[k].source, 'giu');
    if (re.test(s)) {
      slots[k] = 1;
      s = s.replace(new RegExp(SLOT_RE[k].source, 'giu'), (x) => ' '.repeat(x.length));
    }
  }
  const nSlots = slots.morning + slots.afternoon + slots.night;
  if (nSlots && (count === null || count === nSlots)) return [`${slots.morning}-${slots.afternoon}-${slots.night}`, s];
  if (count !== null) return [COUNT_TO_PATTERN[count] || `${count}x/day`, s];
  [m, s] = takeRe(s, reAbbrev);
  if (m) return [ABBREV[m[1].toLowerCase()], s];
  return [null, s];
}

export function extractFood(s) {
  let m;
  [m, s] = takeRe(s, reFoodBefore);
  if (m) return ['Before', s];
  [m, s] = takeRe(s, reFoodAfter);
  if (m) return ['After', s];
  return [null, s];
}

export function extractDuration(s) {
  const d = durationDays(s);
  if (!d) return [null, s];
  return [d.days, cut(s, d.match)];
}

const reConc = /(\d+(?:\.\d+)?)\s*(?:mg|एमजी)?\s*(?:per|\/|प्रति|in|पर)\s*(\d+(?:\.\d+)?)\s*(?:ml|एमएल|मिली)/iu;
const reMl = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:ml|एमएल|मिली|मिलि)${RB}`, 'iu');
const reCountDose = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:goli|golya|tablet|tablets|tab|tabs|capsule|capsules|cap|caps|गोळी|गोळ्या|गोली|गोलियां)${RB}`, 'iu');
const reSachetDose = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:sachets?|pudi|पुडी|पुड्या|packets?|paket|pkt|pouch|पैकेट|पाकीट|पॅकेट)${RB}`, 'iu');
// "roz" / "daily" with nothing else about timing: once a day (a last resort, after slots and counts).
const reDailyOnly = new RegExp(`${LB}(?:roz|rozana|roj|daily|every day|har roz|दररोज|रोज़|रोज)${RB}`, 'iu');
const reHalfTab = new RegExp(`${LB}(?:aadhi|adhi|aadha|adha|half|ardhi|ardha|अर्धी|अर्धा|आधी|आधा)\\s*(?:goli|tablet|tab|गोळी|गोली)${RB}`, 'iu');
const reUnitStrength = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(mg|mcg|microgram|iu|k|g|gm|gram|एमजी|मिग्रॅ)${RB}`, 'iu');
const reBare = /(?<![\d.])(\d+(?:\.\d+)?)(?![\d.])/u;
const FORM_WORDS = [
  ['syrup', ['syrup', 'syp', 'sirap', 'सिरप', 'सायरप', 'पातळ औषध', 'suspension']],
  ['tablet', ['tablet', 'tab', 'goli', 'गोळी', 'गोली']],
  ['capsule', ['capsule', 'cap', 'कॅप्सूल', 'कैप्सूल']],
  ['drops', ['drops', 'drop', 'ड्रॉप्स']],
  ['injection', ['injection', 'inj', 'इंजेक्शन']],
  ['sachet', ['sachet', 'sachets', 'pudi', 'पुडी', 'packet', 'packets', 'paket', 'pkt', 'pouch', 'पैकेट', 'पाकीट', 'पॅकेट']],
];
const FORM_RE = FORM_WORDS.map(([f, ps]) => [f, phraseRe(ps, 'iu')]);

function fmtNum(n) {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

/** Dosing details in a clause without a drug name (also used for the rest of a medicine clause). */
export function parseDosing(clause, drug = null) {
  let s = ` ${clause} `;
  const out = {};
  let v;
  [v, s] = extractFood(s);
  if (v) out.food = v;
  [v, s] = extractFrequency(s);
  if (v) out.frequency = v;
  [v, s] = extractDuration(s);
  if (v) out.durationDays = v;
  let dailyOnly = false;
  if (!out.frequency) {
    let dm;
    [dm, s] = takeRe(s, reDailyOnly);
    if (dm) {
      out.frequency = '1-0-0';
      dailyOnly = true;
    }
  }
  // Sachets / packets are a dose count ("do packet" = 2 sachets), read before the form word is cut,
  // so "1 packet" can never become a strength of "1 mg".
  let sm;
  [sm, s] = takeRe(s, reSachetDose);
  if (sm) {
    out.form = 'sachet';
    out.doseValue = Number(sm[1]);
    out.doseUnit = 'sachet';
    // "do packet roz" (2 a day, nothing else said about timing): one sachet morning and night.
    const n = out.doseValue;
    if (dailyOnly && Number.isInteger(n) && n >= 2 && n <= 4 && COUNT_TO_PATTERN[n]) {
      out.frequency = COUNT_TO_PATTERN[n];
      out.doseValue = 1;
    }
  }
  for (const [f, re] of FORM_RE) {
    const m = re.exec(s);
    if (m) {
      out.form = f;
      if (f !== 'tablet' && f !== 'capsule') s = cut(s, m);
      break;
    }
  }
  let m;
  [m, s] = takeRe(s, reConc);
  if (m) {
    out.strengthValue = Number(m[1]);
    out.strengthUnit = 'mg';
    out.perMl = Number(m[2]);
    out.form = 'syrup';
  }
  [m, s] = takeRe(s, reMl);
  if (m) {
    out.doseValue = Number(m[1]);
    out.doseUnit = 'ml';
  }
  [m, s] = takeRe(s, reHalfTab);
  if (m) {
    out.doseValue = 0.5;
    out.doseUnit = 'tablet';
  }
  [m, s] = takeRe(s, reCountDose);
  if (m) {
    out.doseValue = Number(m[1]);
    out.doseUnit = /cap/i.test(m[0]) ? 'capsule' : 'tablet';
    // "ek goli subah, ek goli raat": every later count is a dose too, never a strength of "1 mg".
    for (let more; ([more, s] = takeRe(s, reCountDose)), more;) if (Number(more[1]) !== out.doseValue) out.unevenDose = true;
  }
  if (out.strengthValue === undefined) {
    [m, s] = takeRe(s, reUnitStrength);
    if (m) {
      const u = m[2].toLowerCase();
      out.strengthValue = u === 'k' ? Number(m[1]) * 1000 : u === 'g' || u === 'gm' || u === 'gram' ? Number(m[1]) * 1000 : Number(m[1]);
      out.strengthUnit = u === 'k' || u === 'iu' ? 'IU' : u === 'mcg' || u === 'microgram' ? 'mcg' : 'mg';
    }
  }
  if (out.strengthValue === undefined && drug) {
    [m, s] = takeRe(s, reBare);
    if (m) {
      out.strengthValue = Number(m[1]);
      out.strengthUnit = drug.unit;
    }
  }
  out.rest = s.replace(/\s+/g, ' ').trim();
  return out;
}

function strengthString(d) {
  if (d.strengthValue === undefined || d.strengthValue === null) return null;
  if (d.perMl) return `${fmtNum(d.strengthValue)} mg/${fmtNum(d.perMl)} ml`;
  return `${fmtNum(d.strengthValue)} ${d.strengthUnit || 'mg'}`;
}

/** Build a medicine from a drug mention and its clause text (numberized, lowercase). */
function buildMedicine(mention, segment, leadForm = null) {
  const drug = mention.drug;
  const rel = segment.indexOf(mention.text);
  let rest = rel >= 0 ? segment.slice(0, rel) + ' ' + segment.slice(rel + mention.text.length) : segment;
  let brand = mention.brand;
  // Brand followed directly by its strength: "Dolo 650" -> brand "Dolo 650"; "Uprise D3 60k".
  if (brand && rel >= 0) {
    const after = segment.slice(rel + mention.text.length);
    const bm = /^\s*(\d+(?:\.\d+)?)(\s*k)?(?![\d.])/i.exec(after);
    if (bm && !/^\s*\d+\s*(?:baar|bar|vela|din|divas|days?|ml)/i.test(after)) brand = `${brand} ${bm[1]}${bm[2] ? 'K' : ''}`;
  }
  // "Montair LC", "Telma H 40", "Zerodol SP", "Glycomet GP": a combination sold under the brand. Only one
  // ingredient is known here, so the medicine is never saved as that one ingredient without asking.
  let combo = null;
  if (mention.brand && rel >= 0) {
    const cm = /^\s*-?\s*(LC|SP|AV|GP|MR|CV|DSR|DS|AM|AT|CT|CL|LS|XL|M|H|D|L|Plus|Forte|Trio|Gold|Kid)(?![\p{L}\p{M}])/iu.exec(segment.slice(rel + mention.text.length));
    if (cm) {
      combo = `${mention.brand} ${cm[1].length <= 3 ? cm[1].toUpperCase() : titleCase(cm[1])}`;
      rest = rest.replace(new RegExp(`(?<![\\p{L}])${cm[1]}(?![\\p{L}\\p{M}])`, 'iu'), ' ');
      brand = combo;
    }
  }
  const onlyNegation = reNegWord.test(rest) && !/\d/.test(rest) && !meaningful(rest.replace(new RegExp(`${LB}${NEG}`, 'giu'), ' '));
  const removeCue = hasPhrase(rest, REMOVE_CUES) || onlyNegation;
  if (removeCue) {
    return { type: 'remove_med', generic: drug.generic, spoken: mention.text, ambiguous: mention.ambiguous };
  }
  const d = parseDosing(leadForm ? `${leadForm} ${rest}` : rest, drug);
  const form = d.form || drug.form;
  const med = {
    generic: drug.generic,
    brand: brand || null,
    form,
    strength: strengthString(d),
    strengthValue: d.strengthValue ?? null,
    strengthUnit: d.strengthValue !== undefined ? d.strengthUnit || drug.unit : null,
    perMl: d.perMl ?? null,
    dose: d.doseValue !== undefined ? `${fmtNum(d.doseValue)} ${d.doseUnit}` : null,
    doseValue: d.doseValue ?? null,
    doseUnit: d.doseUnit ?? null,
    frequency: d.frequency ?? null,
    durationDays: d.durationDays ?? null,
    food: d.food ?? null,
    notes: '',
    source: 'voice',
    spoken: mention.text,
    matchScore: mention.score,
    ambiguous: combo ? [combo] : mention.ambiguous || null,
    ...(combo ? { combination: combo } : {}),
  };
  return { type: 'add_med', med };
}

function dosingChanges(d) {
  const c = {};
  for (const k of ['food', 'frequency', 'durationDays', 'form']) if (d[k] !== undefined) c[k] = d[k];
  if (d.strengthValue !== undefined) {
    c.strengthValue = d.strengthValue;
    c.strengthUnit = d.strengthUnit ?? null;
    c.perMl = d.perMl ?? null;
    c.strength = strengthString(d);
  }
  if (d.doseValue !== undefined) {
    c.doseValue = d.doseValue;
    c.doseUnit = d.doseUnit;
    c.dose = `${fmtNum(d.doseValue)} ${d.doseUnit}`;
  }
  return c;
}

// "Marathi mein bolo", "Hindi mein baat karo", "speak in English", "मराठीत बोला", "हिंदी में बोलो"
const LANG_CMD = [
  ['mr', /(?:marathi|मराठी)\s*(?:mein|me|madhye|त|मध्ये|में)?\s*(?:bolo|boliye|bola|baat karo|samjhao|sanga|बोला|बोलो|सांगा|बोलिए)|(?:speak|talk|explain)\s+(?:in\s+)?marathi|मराठीत\s*(?:बोला|सांगा)/iu],
  ['hi', /(?:hindi|हिंदी|हिन्दी)\s*(?:mein|me|madhye|त|मध्ये|में)?\s*(?:bolo|boliye|bola|baat karo|samjhao|sanga|बोला|बोलो|सांगा|बोलिए)|(?:speak|talk|explain)\s+(?:in\s+)?hindi|हिंदीत\s*(?:बोला|सांगा)/iu],
  ['en', /(?:english|इंग्लिश|इंग्रजी)\s*(?:mein|me|madhye|त|मध्ये|में)?\s*(?:bolo|boliye|bola|baat karo|samjhao|sanga|बोला|बोलो|सांगा|बोलिए)|(?:speak|talk|explain)\s+(?:in\s+)?english|इंग्रजीत\s*(?:बोला|सांगा)/iu],
];
export function matchLanguageCommand(text) {
  for (const [lang, re] of LANG_CMD) if (re.test(String(text))) return lang;
  return null;
}

/**
 * "patient pregnant hai", "garbhavati aahe", "7 mahine ki pregnancy", "third trimester",
 * "pregnant nahi hai" -> { status, trimester } or null.
 */
/**
 * "Isko sulfa se allergy hai", "allergic to penicillin", "mujhe dust se allergy hai", "पेनिसिलिनची ऍलर्जी आहे".
 * Returns { name, reaction } for the patient's record, or null. A question ("koi allergy hai?"), a
 * negative ("allergy nahi hai"), a diagnosis ("allergic rhinitis") or a medicine *for* an allergy
 * ("Cetirizine allergy ke liye") records nothing. Adding an allergy only makes the checks stricter.
 */
const ALLERGEN_GROUPS = [
  [/\bpenicillin|पेनिसिलिन/iu, 'Penicillin'], [/\b(sulfa|sulpha|sulph)|सल्फा/iu, 'Sulfa drugs'], [/\b(nsaids?|painkillers?)\b/iu, 'NSAIDs'],
  [/\baspirin|ऍस्पिरिन|एस्पिरिन/iu, 'Aspirin'], [/\bcephalosporins?\b/iu, 'Cephalosporins'], [/\bmacrolides?\b/iu, 'Macrolides'],
  [/\b(fluoro)?quinolones?\b/iu, 'Fluoroquinolones'], [/\bstatins?\b/iu, 'Statins'],
];
const ALLERGEN_OTHER = [
  [/\bdust\b|धूळ|धूल/iu, 'Dust'], [/\bpollen\b/iu, 'Pollen'], [/\bpeanuts?\b|shengdana|शेंगदाणे|मूंगफली/iu, 'Peanuts'], [/\beggs?\b|anda|अंडा|अंडी/iu, 'Egg'],
  [/\bmilk\b|doodh|दूध/iu, 'Milk'], [/\b(seafood|shellfish|prawns?|jhinga)\b/iu, 'Seafood'], [/\blatex\b/iu, 'Latex'], [/\biodine\b/iu, 'Iodine'],
];
const REACTIONS = [[/\brash|ras(h)?\s*(aat|aa)|chakatte|चकत्ते|पुरळ/iu, 'Rash'], [/\bswell|sujan|soojan|सूजन|सूज/iu, 'Swelling'],
  [/\bitch|khujli|खुजली|खाज/iu, 'Itching'], [/\bsaans|breath|श्वास|सांस/iu, 'Breathing trouble']];
export function parseAllergy(text) {
  const t = String(text || '');
  if (!/allerg|एलर्जी|ऍलर्जी|अॅलर्जी|अलर्जी|ॲलर्जी/iu.test(t)) return null;
  if (/[?？]/.test(t) || /\b(kya|koi|any|kahi|kuch|kasli|kuthli)\b|क्या|कोई|काही/iu.test(t)) return null;
  if (/\b(nahi|nahin|nai|no|not|none|nil)\b|नहीं|नाही|नही/iu.test(t)) return null;
  if (/rhinitis|conjunctivitis|ke liye|sathi|साठी|के लिए|\bfor (?:the |an? )?allerg|allergy (?:ki|chi|ka) (?:dawa|dava|goli|tablet|medicine)/iu.test(t)) return null;
  // It has to say the patient has it: "... se/la/chi allergy hai/aahe", "allergic to ...", "allergy to ...", "... allergy add".
  if (!/(allerg\w*|एलर्जी|ऍलर्जी|अॅलर्जी|अलर्जी|ॲलर्जी)\s*(hai|he|h|aahe|ahe|aah|है|आहे|hoti|hote|होती|होते|add|note|likho|lihaa|to|from)(?=$|[\s,.।!])|allergic|allergy\s+(?:to|from|hai|aahe)/iu.test(t) && !/\b(add|note)\s+allergy/iu.test(t)) return null;
  let name = null;
  const drug = findDrugMentions(t, { fuzzy: false }).find((m) => m.drug)?.drug;
  if (drug) name = drug.generic;
  name ||= ALLERGEN_GROUPS.find(([re]) => re.test(t))?.[1] || ALLERGEN_OTHER.find(([re]) => re.test(t))?.[1] || null;
  if (!name) return null;
  const reaction = REACTIONS.find(([re]) => re.test(t))?.[1] || null;
  return { name, reaction };
}

export function parsePregnancy(text) {
  const s = numberize(normalize(text));
  const preg = /(pregnan|garbhavati|garbhwati|गर्भवती|गरोदर|garodar|गर्भ से|expecting|pet se hai)/iu.test(s);
  if (!preg) return null;
  if (/(pregnant\s*(nahi|nahin|नहीं|नाही|not)|not\s*pregnant|गर्भवती\s*(नहीं|नाही)|garbhavati\s*nahi|गरोदर\s*नाही)/iu.test(s)) return { status: 'not pregnant', trimester: null };
  let trimester = null;
  const tri = /(first|1st|pehli|pahili|पहली|पहिली|second|2nd|doosri|dusri|दूसरी|दुसरी|third|3rd|teesri|tisri|तीसरी|तिसरी)\s*(trimester|timahi|तिमाही|त्रैमासिक)/iu.exec(s);
  if (tri) trimester = /first|1st|pehli|pahili|पहली|पहिली/iu.test(tri[1]) ? 1 : /second|2nd|doosri|dusri|दूसरी|दुसरी/iu.test(tri[1]) ? 2 : 3;
  const months = /(\d)\s*(?:mahine|mahina|month|months|महीने|महिने|महिना)/iu.exec(s);
  if (!trimester && months) trimester = Number(months[1]) <= 3 ? 1 : Number(months[1]) <= 6 ? 2 : 3;
  const weeks = /(\d{1,2})\s*(?:hafte|weeks?|हफ्ते|आठवडे)/iu.exec(s);
  if (!trimester && weeks) trimester = Number(weeks[1]) <= 13 ? 1 : Number(weeks[1]) <= 27 ? 2 : 3;
  return { status: 'pregnant', trimester };
}

/** Short answers to "Khaane se pehle ya baad?" (only used right after that question). */
export function parseFoodAnswer(text) {
  const s = normalize(text);
  if (/(?:kabhi bhi|kadhihi|any time|anytime|कधीही|कभी भी)/iu.test(s)) return 'Any';
  if (/(?:pehle|pahle|before|aadhi|adhi|purvi|khaali|khali|empty|पहले|आधी|पूर्वी|उपाशी|खाली)/iu.test(s)) return 'Before';
  if (/(?:baad|bad|after|nantar|नंतर|बाद|जेवणानंतर)/iu.test(s)) return 'After';
  return null;
}

// Speech-to-text "hallucinations" on silence/noise and other signs that a line was not heard well.
const HALLUCINATIONS = /^(?:thank you\.?|thanks( for watching)?\.?|you\.?|bye\.?|subtitles? by.*|\.+|okay\.?|hmm+\.?|uh+\.?|music|\[.*\]|धन्यवाद\.?|शुक्रिया\.?)$/iu;
/** True if a spoken doctor line should be re-asked ("Phir se boliye") instead of changing the draft. */
export function lowConfidence(text, actions, { confidence = null } = {}) {
  const t = String(text || '').trim();
  if (!t || t.length < 2) return 'empty';
  if (HALLUCINATIONS.test(t)) return 'likely noise';
  if (confidence != null && confidence < 0.45) return `low confidence (${Math.round(confidence * 100)}%)`;
  const words = t.split(/\s+/);
  if (words.length >= 6 && new Set(words.map((w) => w.toLowerCase())).size <= 2) return 'repeated words';
  if (actions.length && actions.every((a) => a.type === 'note')) return 'not understood';
  return null;
}

function matchCommand(clause) {
  const words = clause.replace(/[^\p{L}\p{M}\p{N}'\s-]/gu, ' ').split(/\s+/).filter(Boolean);
  const core = words.filter((w) => !FILLERS.includes(w)).join(' ');
  for (const c of COMMANDS) {
    for (const p of c.phrases) {
      if (core === p) return c.name;
      if (c.contains && hasPhrase(clause, [p])) return c.name;
    }
  }
  return null;
}

const reNewPatient = new RegExp(`${LB}(?:naya|nayi|nai|nava|navi|navin|new|नया|नई|नवा|नवी|नवीन)\\s*(?:patient|rugn|rugna|marij|mareez|mariz|पेशंट|पेशेंट|रुग्ण|मरीज़|मरीज)${RB}`, 'iu');
const AGE_UNITS = ['saal', 'sal', 'varsh', 'varshacha', 'varshachi', 'varshancha', 'varshanchi', 'years', 'year', 'yrs', 'yr', 'साल', 'वर्ष', 'वर्षांचा', 'वर्षांची', 'वर्षाचा', 'वर्षाची'];
const MALE = ['male', 'purush', 'aadmi', 'mard', 'man', 'boy', 'ladka', 'mulga', 'पुरुष', 'मुलगा', 'लड़का', 'आदमी'];
const FEMALE = ['female', 'stri', 'mahila', 'aurat', 'woman', 'lady', 'girl', 'ladki', 'mulgi', 'bai', 'स्त्री', 'महिला', 'मुलगी', 'लड़की', 'औरत'];

/** "Naya patient, Mohammed Irfan Shaikh, 34 saal" -> { name, age, sex } (sex null unless said). */
export function parseNewPatient(raw) {
  const text = normalize(raw);
  const m = reNewPatient.exec(text);
  if (!m) return null;
  const rawRest = String(raw).normalize('NFC').slice(m.index + m[0].length);
  const tokens = rawRest.split(/[\s,]+/).map((t) => t.replace(/[.।!?:;"']/g, '')).filter(Boolean);
  const lower = tokens.map((t) => t.toLowerCase());
  let age = null;
  let ageIdx = lower.findIndex((t) => AGE_UNITS.includes(t));
  let nameEnd = tokens.length;
  if (ageIdx > 0) {
    // Up to 3 number tokens before the unit ("34", "chautees", "saade 3").
    for (let n = Math.min(3, ageIdx); n >= 1; n--) {
      const v = numberize(lower.slice(ageIdx - n, ageIdx).join(' '));
      if (/^\d+(\.\d+)?$/.test(v.trim())) {
        age = Number(v);
        nameEnd = ageIdx - n;
        break;
      }
    }
  }
  let sex = null;
  if (lower.some((t) => MALE.includes(t))) sex = 'M';
  else if (lower.some((t) => FEMALE.includes(t))) sex = 'F';
  const skip = new Set(['naam', 'name', 'nav', 'naav', 'hai', 'aahe', 'is', 'called', 'नाम', 'नाव', 'है', 'आहे', ...MALE, ...FEMALE, ...AGE_UNITS]);
  const nameTokens = tokens.slice(0, nameEnd).filter((t) => !skip.has(t.toLowerCase()) && !/^\d/.test(t));
  const name = nameTokens.length ? titleCase(nameTokens.join(' ')) : null;
  return { name, age, sex };
}

const reSummary = /^(.+?)\s*(?:ka|ki|ke|cha|chi|che|चा|ची|चे|का|की|के)\s*(?:summary|saransh|सारांश|समरी)\s*(?:batao|sanga|सांगा|बताओ|sunao|सुनाओ)?$/iu;
const reSummaryMr = /^(\S+?)(?:चा|ची|चे)\s*(?:सारांश|समरी)\s*(?:सांगा)?$/u;
export function parsePatientSummaryRequest(clause) {
  const c = clause.replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  const m = reSummaryMr.exec(c) || reSummary.exec(c);
  if (!m) return null;
  const who = m[1].trim();
  if (/^(aaj|aj|आज|today|din)$/iu.test(who)) return null;
  return { name: titleCase(who) };
}

function findTemplate(clause, templates = []) {
  if (!hasPhrase(clause, WORD_TEMPLATE)) return undefined;
  for (const t of templates) {
    const keys = new Set([t.id.replace(/-/g, ' '), ...t.name.toLowerCase().split(/[/,]/).map((x) => x.trim())]);
    for (const tr of t.trigger || []) {
      const k = normalize(tr).replace(new RegExp(`(?:wala|wali|वाला|वाली)?\\s*(?:${alt(WORD_TEMPLATE)})`, 'iu'), '').trim();
      if (k) keys.add(k);
    }
    if (hasPhrase(clause, [...keys].filter(Boolean))) return t.id;
  }
  // Short form: "fever template" for "Viral fever". Only when exactly one template has that word,
  // so a shared word never picks the wrong one.
  const STOP = new Set(['template', 'wala', 'wali', 'lagao', 'laga', 'karo', 'the', 'use', 'and', 'tract', 'infection']);
  const words = (t) => new Set([t.id, t.name, ...(t.trigger || [])].join(' ').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !STOP.has(w) && !WORD_TEMPLATE.includes(w)));
  const said = normalize(clause).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !STOP.has(w));
  const hits = templates.filter((t) => { const w = words(t); return said.some((x) => w.has(x)); });
  return hits.length === 1 ? hits[0].id : null;
}

function findTests(clause, { sentenceCue = false } = {}) {
  const found = [];
  let s = clause;
  for (const t of TEST_DICT) {
    const re = phraseRe(t.phrases, 'iu');
    const m = re.exec(s);
    if (m) {
      found.push(t);
      s = cut(s, m);
    }
  }
  if (!found.length) return null;
  // "CBC, ESR, CRP karwa lo": the cue at the end of the sentence covers every test in the list.
  const cue = sentenceCue || hasPhrase(clause, TEST_CUES);
  // Without a cue word ("test", "likho", ...) only clearly-test words count (CBC, HbA1c, TSH...).
  const tests = found.filter((t) => cue || t.strong).map((t) => t.name);
  // "fasting sugar" or "pp sugar" also match generic "sugar": keep the specific one.
  const specific = tests.filter((n) => n !== 'Blood sugar (fasting and PP)');
  const res = tests.includes('Blood sugar (fasting and PP)') && specific.some((n) => n.startsWith('Blood sugar')) ? specific : tests;
  return res.length ? { tests: res, rest: s } : null;
}

const FOLLOW_UP_WORDS = ['follow-up', 'follow up', 'followup', 'फॉलो-अप', 'फॉलोअप', 'फॉलो अप', 'review', 'parat ya', 'punha ya', 'phir aana',
  'phir se aana', 'phir dikhana', 'dikhane aana', 'dakhvayla ya', 'दाखवायला या', 'पुन्हा या', 'परत या', 'फिर आना', 'फिर दिखाना', 'come back', 'revisit'];
const reTarikh = new RegExp(`(\\d{1,2})\\s*(?:tarikh|tareekh|tarik|तारीख|तारखेला|date|th|st|nd|rd)${RB}`, 'iu');

const reSince = /(?:din|dino|divas|diwas|days?|hafte|hafta|aathavda|weeks?|mahine|mahina|mahinya|months?|saal|varsh|years?|दिन|दिनों|दिवस|हफ्ते|हफ़्ते|आठवडा|महीने|महिन्या|साल|वर्ष)\s*(?:se|pasun|paasun|पासून|से)(?![\p{L}\p{M}])|(?<![\p{L}])since(?![\p{L}])/iu;
// "ek hafte baad dikhao", "paanch din baad milte hain", "8 divsanni bhetu": a follow-up, never a duration.
const reAfterVisit = /(?:baad|nantar|नंतर|बाद|divsanni|दिवसांनी)\s*(?:(?:phir|fir|parat|punha)\s+)?(?:aana|aao|aaiye|aaye|ya|या|आना|आओ|आइए|dikhana|dikhao|dikhaiye|dikhaana|dikha dena|milte|milenge|milna|milo|bhetu|bheta|भेटू|भेटा|दिखाओ|दिखाइए|दिखाना|मिलते|मिलेंगे)/iu;
function parseFollowUp(clause) {
  if (!hasPhrase(clause, FOLLOW_UP_WORDS) && !reAfterVisit.test(clause)) return null;
  const t = reTarikh.exec(clause);
  if (t) return { dayOfMonth: Number(t[1]) };
  if (/(?:next week|agle hafte|agle week|pudhchya aathavdyat|पुढच्या आठवड्यात|अगले हफ्ते)/iu.test(clause)) return { days: 7 };
  const d = durationDays(clause);
  if (d) return { days: d.days };
  return { days: null };
}

const reCertificate = prefixRe(['certificate', 'sertificate', 'certificat', 'प्रमाणपत्र', 'सर्टिफिकेट', 'pramanpatra', 'praman patra'], 'iu');
const reReferral = prefixRe(['referral', 'refer', 'रेफरल', 'रेफर', 'रेफ़रल'], 'iu');

function certificateReason(text) {
  if (hasPhrase(text, ['bed rest'])) return 'Bed rest';
  if (hasPhrase(text, ['aaram', 'aram', 'rest', 'आराम'])) return 'Rest';
  return null;
}

/** When a certificate's leave starts, by voice: "10 tareekh se", "since the 10th", "kal se", "parva pasun". */
export function certificateStart(clause) {
  const s = String(clause);
  const m = /(?<![\p{L}\d])(\d{1,2})\s*(?:st|nd|rd|th)?\s*(?:tareekh|tarikh|tarik|taarikh|tarakh|tarkhe|तारीख|तारीख़|तारखे|तारखेपासून)?\s*(?:se|pasun|paasun|पासून|से)(?![\p{L}])/iu.exec(s)
    || /(?:since|from)\s+(?:the\s+)?(\d{1,2})\s*(?:st|nd|rd|th)(?![\p{L}])/iu.exec(s)
    || /(?:since|from)\s+(?:the\s+)?(\d{1,2})\s+(?:dec|december|nov|november|jan|january)(?![\p{L}])/iu.exec(s);
  if (m && /tareekh|tarikh|tarik|taarikh|तारीख|तारख|since|from|st|nd|rd|th/iu.test(m[0])) {
    const day = Number(m[1]);
    if (day >= 1 && day <= 31) return { dayOfMonth: day };
  }
  if (/(?:day before yesterday|parso se|parson se|parva pasun|parwa pasun|परसों से|परवा पासून)/iu.test(s)) return { offset: -2 };
  if (/(?:since yesterday|from yesterday|kal se|kaal pasun|kal pasun|कल से|काल पासून|कालपासून)/iu.test(s)) return { offset: -1 };
  return null;
}

function parseDocument(clause) {
  if (reCertificate.test(clause)) {
    const fitness = /\bfit(ness)?\b|फिटनेस/iu.test(clause);
    const start = certificateStart(clause);
    // "3 din ka certificate 10 tareekh se": the number before "tareekh" is a date, not the days.
    const c2 = clause.replace(/divsa(?:ncha|nchi|nche|chya|cha|chi|che)(?![\p{L}])/giu, 'divas');
    const d = durationDays(start?.dayOfMonth ? c2.replace(/\d{1,2}\s*(?:st|nd|rd|th)?\s*(?:tareekh|tarikh|tarik|taarikh|तारीख|तारखे)/iu, '') : c2);
    const reason = certificateReason(clause);
    return { type: 'document', kind: fitness ? 'fitness_certificate' : 'medical_certificate', days: fitness ? null : d?.days ?? null, reason, ...(start ? { start } : {}) };
  }
  if (reReferral.test(clause)) {
    let specialty = null;
    for (const [name, ps] of SPECIALTIES) {
      if (prefixRe(ps, 'iu').test(clause)) {
        specialty = name;
        break;
      }
    }
    return { type: 'document', kind: 'referral', specialty };
  }
  if (hasPhrase(clause, ['lab order', 'lab slip', 'test slip', 'lab form'])) return { type: 'document', kind: 'lab_order' };
  return null;
}

function parseRepeat(clause) {
  const hasWhich = hasPhrase(clause, REPEAT_WORDS.which);
  const hasMed = hasPhrase(clause, REPEAT_WORDS.med);
  const hasVerb = hasPhrase(clause, REPEAT_WORDS.verb);
  if (!hasMed || !(hasWhich || hasVerb)) return null;
  const d = durationDays(clause);
  return { type: 'repeat_meds', durationDays: d?.days ?? null };
}

// Vitals
const reBP = /(?:(?:bp|b\.p\.|बीपी|blood pressure|रक्तदाब)\s*(?:hai|aahe|is|:)?\s*)?(?<![\d.])(\d{2,3})\s*(?:\/|by|बाय|over)\s*(\d{2,3})(?![\d.]|\s*ml)/iu;
const reTemp = new RegExp(`(?:temperature|temp|taap|tapman|bukhar|bukhaar|fever|ताप|बुखार|तापमान)\\s*(?:hai|aahe|is|:|of)?\\s*(\\d{2,3}(?:\\.\\d{1,2})?)`, 'iu');
const rePulse = /(?:pulse|nadi|naadi|नाडी|नब्ज़|नब्ज|heart rate|hr)\s*(?:hai|aahe|is|:)?\s*(\d{2,3})/iu;
const reFasting = /(?:fasting(?:\s*sugar)?|fbs)\s*(?:hai|aahe|is|:)?\s*(\d{2,3})/iu;
const rePP = /(?:pp(?:\s*sugar)?|ppbs|post\s*prandial)\s*(?:hai|aahe|is|:)?\s*(\d{2,3})/iu;
const reRandomSugar = /(?:random\s*sugar|rbs|sugar|शुगर|साखर)\s*(?:hai|aahe|is|:)?\s*(\d{2,3})/iu;
const reWeight = /(?:weight|wazan|vajan|wajan|vazan|वजन|वज़न)\s*(?:hai|aahe|is|:)?\s*(\d{1,3}(?:\.\d)?)\s*(?:kilo|kg|किलो)?/iu;
const reWeight2 = new RegExp(`(\\d{1,3}(?:\\.\\d)?)\\s*(?:kilo|kg|किलो)${RB}`, 'iu');
const reSpO2 = /(?:spo2|sp o2|oxygen|saturation|ऑक्सिजन)\s*(?:hai|aahe|is|:)?\s*(\d{2,3})/iu;

export function parseVitals(clause) {
  const v = {};
  let s = clause;
  let m;
  [m, s] = takeRe(s, reBP);
  if (m) {
    const sys = Number(m[1]), dia = Number(m[2]);
    if (sys >= 70 && sys <= 260 && dia >= 40 && dia <= 160 && sys > dia) v.bp = `${sys}/${dia}`;
  }
  [m, s] = takeRe(s, reTemp);
  if (m) {
    const t = Number(m[1]);
    if (t >= 93 && t <= 108) v.tempF = t;
    else if (t >= 34 && t <= 42.5) v.tempF = Math.round(((t * 9) / 5 + 32) * 10) / 10; // spoken in °C
  }
  [m, s] = takeRe(s, rePulse);
  if (m) v.pulse = Number(m[1]);
  [m, s] = takeRe(s, reFasting);
  if (m) v.fastingSugar = Number(m[1]);
  [m, s] = takeRe(s, rePP);
  if (m) v.ppSugar = Number(m[1]);
  [m, s] = takeRe(s, reRandomSugar);
  if (m) v.randomSugar = Number(m[1]);
  [m, s] = takeRe(s, reWeight);
  if (!m) [m, s] = takeRe(s, reWeight2);
  if (m) v.weightKg = Number(m[1]);
  [m, s] = takeRe(s, reSpO2);
  if (m) v.spo2 = Number(m[1]);
  return Object.keys(v).length ? { vitals: v, rest: s } : null;
}

function matchDict(clause, dict) {
  const hits = [];
  for (const [phrases, en] of dict) if (hasPhrase(clause, phrases)) hits.push(en);
  return hits;
}

let reValueChangeCache = null;
const reValueChange = {
  exec(s) {
    reValueChangeCache ||= new RegExp(`(\\d+(?:\\.\\d+)?|do|don|दो|दोन)\\s*(mg|ml|mcg)?\\s*(?:${alt(NEG_WORDS)})${RB}\\s*,?\\s*(\\d+(?:\\.\\d+)?)\\s*(mg|ml|mcg)?\\s*(\\S+)?`, 'iu');
    return reValueChangeCache.exec(s);
  },
};

/** Meaningful leftover text (ignores fillers / punctuation). */
function meaningful(s) {
  return s
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w && !FILLERS.includes(w) && !NEG_WORDS.includes(w) && !['hai', 'aahe', 'he', 'ahe', 'है', 'आहे', 'ka', 'ki', 'ke', 'aur', 'add', 'karo', 'kara'].includes(w))
    .join(' ');
}

// ---------- self-corrections ("650 nahi, 500", "teen baar... nahi, do baar", "Amoxicillin... nahi, Azithromycin") ----------
// Spellings vary between transcripts ("nahiin", "nahee", "nhi", "नहिं"): keep this list generous.
export const NEG_WORDS = ['nahi', 'nahin', 'nahiin', 'nahii', 'nahee', 'nahim', 'nai', 'nhi', 'nahi ji', 'naahi', 'naahin', 'नहीं', 'नही', 'नहिं', 'नहि', 'नई', 'नाही', 'नाहीं',
  'no', 'not', 'actually', 'sorry', 'matlab', 'i mean', 'मतलब', 'correction', 'galat', 'गलत', 'chuk', 'चूक'];
const NEG1 = `(?:${alt(NEG_WORDS)})${RB}`;
const NEG = `${NEG1}(?:[\\s,;:.…-]*${NEG1})*`;
const SEP = '[\\s,;:.…-]*';
const TIME_UNITS = [...COUNT_UNITS, ...DAY_UNITS, ...WEEK_UNITS, ...MONTH_UNITS];
const DOSE_UNITS = ['mg', 'ml', 'mcg', 'iu', 'k', 'एमजी', 'एमएल'];
const ALL_UNITS = alt([...TIME_UNITS, ...DOSE_UNITS]);
const reNumFix = new RegExp(`(?<![\\d.])(\\d+(?:\\.\\d+)?)(?:\\s*(${ALL_UNITS})${RB})?${SEP}${NEG}${SEP}(\\d+(?:\\.\\d+)?)(?:\\s*(${ALL_UNITS})${RB})?`, 'iu');
const reWordTwoBeforeNeg = new RegExp(`${LB}(?:do|don|दो|दोन)(?=${SEP}${NEG})`, 'giu');
const SLOT_ALL = Object.values(SLOT_WORDS).flat();
const reSlotFix = new RegExp(`${LB}(?:${alt(SLOT_ALL)})${RB}${SEP}${NEG}${SEP}((?:${alt(SLOT_ALL)})${RB})`, 'iu');
const reFoodFix = new RegExp(`${LB}(?:${alt([...FOOD_AFTER, ...FOOD_BEFORE])})${RB}${SEP}${NEG}${SEP}((?:${alt([...FOOD_AFTER, ...FOOD_BEFORE])})${RB})`, 'iu');
const reNegWord = new RegExp(`${LB}${NEG}`, 'iu');
// "X ya Y", "X or Y", "X किंवा Y": two drug names offered as alternatives.
const reAlt = /^[\s,.…?-]*(?:ya phir|या फिर|ya|or|athva|athwa|अथवा|किंवा|या)[\s,.…?-]*$/iu;
/** A sentence that is only "X ya Y" (no dose): the decision comes in the next sentence. */
function onlyAlternatives(sentence) {
  const n = numberize(normalize(sentence));
  if (/\d/.test(n)) return false;
  const ms = findDrugMentions(n);
  if (ms.length < 2) return false;
  if (!/^[\s,.…?-]*$/.test(n.slice(0, ms[0].start)) || !/^[\s,.…?!।-]*$/.test(n.slice(ms.at(-1).end))) return false;
  return ms.slice(1).every((m, i) => reAlt.test(n.slice(ms[i].end, m.start)));
}
const isTimeUnit = (u) => !!u && TIME_UNITS.includes(u.toLowerCase());

/**
 * Resolve spoken self-corrections inside one sentence so only the final value remains.
 * "paracetamol 650 nahi, 500" -> "paracetamol 500"; "3 baar, nahi, 2 baar" -> "2 baar";
 * "raat ko nahi subah" -> "subah"; "khaane se pehle nahi khaane ke baad" -> "khaane ke baad".
 * A bare "650 nahi 500" with no medicine before it is left alone: it corrects the draft (change_value).
 * Returns { text, removed: [generic] } where removed lists medicines the speaker took back.
 */
export function selfCorrect(sentence) {
  let s = sentence.replace(reWordTwoBeforeNeg, '2');
  for (let guard = 0; guard < 10; guard++) {
    const m = reNumFix.exec(s);
    if (!m) break;
    const [whole, , unitX, y, unitY] = m;
    // Devanagari names ("पैरासिटामोल") only match through the transliterating fuzzy matcher, so use
    // it, but count only confident (non-ambiguous) matches.
    const drugBefore = findDrugMentions(s.slice(0, m.index)).some((d) => !d.ambiguous?.length);
    if (!isTimeUnit(unitX) && !isTimeUnit(unitY) && !drugBefore) break;
    const unit = unitY || unitX || '';
    s = `${s.slice(0, m.index)}${y}${unit ? ` ${unit}` : ''}${s.slice(m.index + whole.length)}`;
  }
  for (const re of [reSlotFix, reFoodFix]) {
    for (let guard = 0; guard < 5; guard++) {
      const m = re.exec(s);
      if (!m) break;
      s = `${s.slice(0, m.index)}${m[1]}${s.slice(m.index + m[0].length)}`;
    }
  }
  // Thinking aloud between alternatives: "Cefixime ya cefuroxime... cefixime 200 BD" means only the
  // last, dosed mention counts. Both earlier names go (never saved), but only when one of them is
  // said again later with no dosing in between.
  const alternatives = [];
  for (let guard = 0; guard < 3; guard++) {
    const ms = findDrugMentions(s);
    let cut = false;
    for (let i = 0; i + 1 < ms.length && !cut; i++) {
      if (!reAlt.test(s.slice(ms[i].end, ms[i + 1].start))) continue;
      const pair = [ms[i].drug, ms[i + 1].drug];
      const k = ms.findIndex((m, idx) => idx > i + 1 && pair.includes(m.drug));
      if (k > 0 && !/\d/.test(s.slice(ms[i + 1].end, ms[k].start))) {
        s = s.slice(0, ms[i].start) + s.slice(ms[k].start);
        cut = true;
      } else if (k < 0 && ms[i].drug !== ms[i + 1].drug) {
        // Never resolved ("Cefixime ya cefuroxime 200"): one medicine, and the doctor is asked which.
        alternatives.push([ms[i].drug.generic, ms[i + 1].drug.generic]);
        s = s.slice(0, ms[i].end) + s.slice(ms[i + 1].end);
        cut = true;
      }
    }
    if (!cut) break;
  }
  // Drug corrections: "amoxicillin, nahi, azithromycin 500 ..." drops amoxicillin and its details.
  const removed = [];
  for (let guard = 0; guard < 5; guard++) {
    const ms = findDrugMentions(s);
    let cutDone = false;
    for (let i = 0; i + 1 < ms.length; i++) {
      const between = s.slice(ms[i].end, ms[i + 1].start);
      if (reNegWord.test(between) && !hasPhrase(between, REMOVE_CUES)) {
        removed.push(ms[i].drug.generic);
        s = s.slice(0, ms[i].start) + s.slice(ms[i + 1].start);
        cutDone = true;
        break;
      }
    }
    if (!cutDone) break;
  }
  return { text: s.replace(/\s{2,}/g, ' ').replace(/^[\s,;]+/, ''), removed, alternatives };
}

/**
 * Parse a doctor's utterance into ordered actions.
 * ctx: { templates }   (templates from the store, for "acidity wala template")
 */
// "Dolo li thi" / "Crocin khayi thi" / "Calpol diya tha" / "I took a Crocin": a medicine already TAKEN is
// history, not a prescription (GP feedback: Paracetamol kept getting added). With such a past-tense cue,
// a medicine with no frequency and no duration is not added; a real order ("Dolo 650 teen baar teen din") still is.
export const HISTORY_TAKEN = /(?<![\p{L}\p{M}])(?:li thi|li thee|liya tha|le li thi|le li|khayi thi|khai thi|khayi|khaya tha|kha li thi|kha li|diya tha|di thi|de di thi|de diya tha|dili hoti|dila hota|dili|dila|ghetli|ghetla|ghetle|ghetli hoti|ghetla hota|took|had taken|have taken|was taking|have been taking|gave|given|ली थी|लिया था|खाई थी|खाया था|दिया था|दी थी|घेतली|घेतला|घेतले|दिली|दिला)(?![\p{L}\p{M}])/iu;

// An order in the same line: "ab Dolo 650 teen baar lo", "continue karo", "take it twice".
const PRESCRIBE = /(?<![\p{L}\p{M}])(?:lo|lena|le lo|lijiye|lijie|khao|khaiye|khana hai|ghya|ghyaa|ghyayla|ghyaychi|ghyaycha|take|give|dena|dijiye|start|continue|ab|aata|now|chalu kara|chalu theva|chalu rakho|(?:\d+|ek|do|teen|char|chaar|don|tin|one|two|three)\s*(?:baar|bar|vela|vel|times)|once|twice|thrice|लो|लेना|लीजिए|खाओ|घ्या|अब|आता)(?![\p{L}\p{M}])/iu;

// Words a dose / timing edit can start with ("ek baar", "nahi, do baar", "subah khali pet", "make it twice").
const EDIT_LEAD = new Set(['ek', 'do', 'teen', 'char', 'chaar', 'paanch', 'panch', 'don', 'tin', 'one', 'two', 'three', 'four', 'five', 'baar', 'bar', 'vela', 'roz', 'rozana', 'daily',
  'subah', 'sakali', 'dopahar', 'dupari', 'shaam', 'sham', 'sandhyakali', 'raat', 'ratri', 'raatri', 'night', 'morning', 'evening', 'khali', 'khaane', 'khane', 'jevnanantar', 'jevnapurvi', 'before', 'after', 'food',
  'nahi', 'nahin', 'nai', 'no', 'not', 'na', 'haan', 'ha', 'ho', 'yes', 'ok', 'theek', 'thik', 'make', 'change', 'karo', 'kar', 'kara', 'isko', 'usko', 'ise', 'use', 'ye', 'yeh', 'it', 'that', 'this', 'ab', 'aur', 'and', 'also', 'then', 'phir', 'sirf', 'only', 'dose', 'tablet', 'tab', 'goli', 'syrup', 'capsule', 'cap',
  'din', 'divas', 'days', 'day', 'week', 'hafte', 'mahina', 'month', 'for', 'tak', 'paryant', 'half', 'aadhi', 'adhi', 'sos', 'jarurat', 'zarurat', 'when', 'needed', 'the', 'a', 'an', 'to', 'please', 'bas', 'same', 'wahi', 'continue', 'chalu', 'band', 'stop', 'remove', 'hatao', 'cancel', 'delete', 'undo', 'mg', 'ml']);
// People and everyday words a line can start with: never a medicine name.
const NOT_A_NAME = new Set(['doctor', 'dr', 'doc', 'sir', 'madam', 'mam', 'maam', 'ji', 'didi', 'bhai', 'bhaiya', 'tai', 'kaka', 'kaku', 'beta', 'beti', 'baba', 'hello', 'hi', 'namaste', 'namaskar', 'mujhe', 'mera', 'meri', 'mere', 'maine', 'mala', 'majha', 'majhi', 'mi', 'my', 'we', 'he', 'she', 'they', 'wo', 'woh', 'patient', 'bachcha', 'bachche', 'mulga', 'mulgi', 'aai', 'mummy', 'papa', 'kal', 'kaal', 'kaali', 'kalcha', 'parso', 'parsu', 'parva', 'parwa', 'aaj', 'aata', 'abhi', 'roj', 'today', 'yesterday', 'tonight', 'last', 'since', 'sir', 'subah', 'sham', 'shaam', 'dopahar', 'sakal', 'ratri', 'raat', 'pet', 'sir', 'body', 'fever', 'bukhar', 'taap', 'khansi', 'cough', 'dard', 'pain', 'sugar', 'bp', 'weight', 'wazan', 'temp', 'pulse', 'blood', 'urine']);
/**
 * "Xyzomab 200 ek baar" / "Rantac 150 do baar": a name we do not know, then a dose. Without this check the
 * line became an edit of the medicine on screen (wrong drug changed). Returns the unknown name or null.
 */
const FORM_WORD = '(?:tab|tabs|tablet|tablets|cap|caps|capsule|capsules|syp|syrup|susp|suspension|drops?|inj|injection)';
const DOSE_AHEAD = '(?=[\\s,]+(?:\\d|(?:ek|do|teen|char|chaar|don|tin|one|two|three|four)\\s+(?:baar|bar|vela|times|goli|tablet|tab|capsule)|roz|rozana|daily|once|twice|thrice|subah|sakali|raat|ratri|night|morning|sos|zarurat|jarurat))';
const reUnknownLead = new RegExp(`^\\s*(?:${FORM_WORD}\\.?\\s+)?([A-Za-z][A-Za-z-]{2,})((?:[\\s-]+(?!${FORM_WORD}(?![A-Za-z]))[A-Za-z][A-Za-z0-9]{0,5}){0,2}?)(?:\\s+(${FORM_WORD}))?${DOSE_AHEAD}`, 'iu');
function unknownMedicineLead(text) {
  const m = reUnknownLead.exec(String(text ?? ''));
  if (!m || EDIT_LEAD.has(m[1].toLowerCase()) || NOT_A_NAME.has(m[1].toLowerCase())) return null;
  // Extra words belong to the name ("Cheston Cold", "Glimisave M2"), unless they are dosing / everyday words.
  const extra = (m[2] || '').trim().split(/[\s-]+/).filter(Boolean);
  if (extra.some((w) => EDIT_LEAD.has(w.toLowerCase()) || NOT_A_NAME.has(w.toLowerCase()))) return null;
  if (findDrugMentions(numberize(normalize(m[0]))).length) return null;
  const name = [titleCase(m[1]), ...extra.map((w) => (w.length <= 3 || /\d/.test(w) ? w.toUpperCase() : titleCase(w)))].join(' ');
  return { name, end: m[0].length, form: m[3] || (/^\s*([A-Za-z]+)/.exec(m[0])?.[1]?.match(new RegExp(`^${FORM_WORD}$`, 'i')) ? /^\s*([A-Za-z]+)/.exec(m[0])[1] : null) };
}

/**
 * "Domperidone ki jagah Ondansetron 4 mg", "X ke badle Y", "X ऐवजी Y", "instead of X give Y": a swap.
 * Rewritten to the form the parser already reads as one ("X nahi, Y"), so X is replaced, not kept twice.
 */
const INSTEAD = '(?:ki\\s+jagah|ke\\s+jagah|ki\\s+jaga|ke\\s+badle|ke\\s+badley|ke\\s+bajaye|chya\\s+aivaji|chya\\s+aiwaji|aivaji|aiwaji|की\\s+जगह|के\\s+बदले|च्या\\s+ऐवजी|ऐवजी|in\\s+place\\s+of)';
export function rewriteInstead(text) {
  let t = String(text ?? '');
  // "instead of X (give|use|de do|do) Y" -> "X nahi, Y"
  t = t.replace(/\binstead\s+of\s+(.+?)\s*(?:,\s*|\s+)(?:give|use|start|prescribe|de\s+do|do|dijiye|dya)\s+/iu, '$1 nahi, ');
  // "X ki jagah Y" -> "X nahi, Y"
  t = t.replace(new RegExp(`\\s+${INSTEAD}\\s+`, 'iu'), ' nahi, ');
  return t;
}

export function parseDoctor(text, ctx = {}) {
  text = rewriteInstead(text);
  let acts = parseDoctorLine(text, ctx);
  const t = String(text ?? '');
  // An unknown medicine name never edits another medicine: it is added, marked unclear (red, must confirm).
  if (!acts.some((a) => a.type === 'add_med') && acts.some((a) => ['update_med', 'change_value', 'set_value'].includes(a.type))) {
    const lead = unknownMedicineLead(t);
    if (lead) {
      const name = lead.name;
      // Read the dosing as if it were a known medicine (with any form word kept), then put the name back.
      const probe = parseDoctorLine(`${lead.form ? `${lead.form} ` : ''}Paracetamol ${t.slice(lead.end)}`, ctx).find((a) => a.type === 'add_med');
      const base = probe?.med || { form: 'tablet', strength: null, strengthValue: null, strengthUnit: null, perMl: null, dose: null, doseValue: null, doseUnit: null, frequency: null, durationDays: null, food: null };
      acts = [...acts.filter((a) => !['update_med', 'change_value', 'set_value'].includes(a.type)),
        { type: 'add_med', med: { ...base, generic: name, brand: null, spoken: name.toLowerCase(), matchScore: 0, ambiguous: [name], notInList: true, notes: '', source: 'voice' } }];
    }
  }
  if (!HISTORY_TAKEN.test(t)) return acts;
  // History only ("Dolo li thi", "I took a Crocin last night"): nothing is prescribed.
  if (!PRESCRIBE.test(t)) return acts.filter((a) => a.type !== 'add_med');
  // History and an order in one line: keep only medicines given as a real order.
  return acts.filter((a) => !(a.type === 'add_med' && !a.med?.frequency && a.med?.durationDays == null));
}

function parseDoctorLine(text, ctx = {}) {
  const actions = [];
  const reNegAfterQ = new RegExp(`[?？]+(?=[\\s,]*${NEG1})`, 'giu');
  const softened = String(text ?? '').replace(/\.{2,}|…/g, ', ').replace(/\s+[-–—]+\s+/g, ', ').replace(reNegAfterQ, ', ');
  // Transcripts put a full stop after "Cefixime या Cefuroxime." Keep it with the sentence that decides.
  const sentences = [];
  for (const sn of splitSentences(softened)) {
    const prev = sentences.at(-1);
    if (prev && onlyAlternatives(prev) && findDrugMentions(numberize(normalize(sn)))[0]?.start <= 1) sentences[sentences.length - 1] = `${prev.replace(/[.।!?]+\s*$/, '')}, ${sn}`;
    else sentences.push(sn);
  }
  for (const sentenceRaw of sentences) {
    const np = parseNewPatient(sentenceRaw);
    if (np) {
      actions.push({ type: 'command', name: 'new_patient', patient: np, original: sentenceRaw });
      continue;
    }
    let pre = numberize(normalize(sentenceRaw));
    // A clip that *starts* with "nahi" corrects the medicine just dictated (the speaker paused
    // and the previous clip was already sent): "nahi, 500" / "nahi, Azithromycin 500 ...".
    const lead = actions.length === 0 ? new RegExp(`^\\s*${NEG}[\\s,;:.…-]*`, 'iu').exec(pre) : null;
    if (lead) {
      const rest = pre.slice(lead[0].length);
      const firstDrug = findDrugMentions(rest)[0];
      const bare = /^(\d+(?:\.\d+)?)\s*(mg|ml|mcg)?\s*$/iu.exec(rest.trim());
      if (firstDrug && firstDrug.start <= 2) {
        actions.push({ type: 'remove_med', target: 'focus', soft: true });
        pre = rest;
      } else if (bare) {
        actions.push({ type: 'set_value', value: Number(bare[1]), unit: bare[2] || null });
        continue;
      }
    }
    const corrected = selfCorrect(pre);
    const sentence = corrected.text;
    // A medicine the speaker took back may already be in the draft (edit mode): remove it if so.
    for (const g of corrected.removed) actions.push({ type: 'remove_med', generic: g, soft: true });
    const sentenceStart = actions.length;
    let lastMed = null; // last add_med in this sentence, for "Azithromycin 500 roz ek vela, teen divas"
    let lastRepeat = null; // "Pichli dawai continue karo, teen mahine"
    let lastCert = null; // "Do din ka medical certificate banao, aaram ke liye"

    for (const clause of sentence.split(/\s*[,;]\s*/).map((c) => c.trim()).filter(Boolean)) {
      const summary = parsePatientSummaryRequest(clause);
      if (summary) {
        actions.push({ type: 'command', name: 'patient_summary', patientName: summary.name });
        continue;
      }
      // Template / repeat / documents / tests take precedence over drug names ("Vitamin D test").
      const tpl = findTemplate(clause, ctx.templates);
      if (tpl !== undefined) {
        actions.push({ type: 'template', id: tpl, spoken: clause });
        continue;
      }
      const rep = parseRepeat(clause);
      if (rep) {
        actions.push(rep);
        lastRepeat = rep;
        continue;
      }
      const doc = parseDocument(clause);
      if (doc) {
        if (doc.kind === 'medical_certificate' && !doc.reason) doc.reason = certificateReason(sentence);
        actions.push(doc);
        if (doc.kind === 'medical_certificate') lastCert = doc;
        continue;
      }
      if (lastCert && /(?:ke liye|ki wajah se|sathi|साठी|के लिए|because of|for)/iu.test(clause)) {
        lastCert.reason = lastCert.reason || certificateReason(clause) || titleCase(clause.replace(/(?:ke liye|sathi|साठी|के लिए|for)/giu, '').trim());
        continue;
      }
      const tests = findTests(clause, { sentenceCue: hasPhrase(sentence, TEST_CUES) });
      if (tests && (hasPhrase(clause, TEST_CUES) || (hasPhrase(sentence, TEST_CUES) && !meaningful(tests.rest)) || !findDrugMentions(tests.rest, { fuzzy: false }).length)) {
        actions.push({ type: 'tests', tests: tests.tests });
        continue;
      }
      const fu = parseFollowUp(clause);
      if (fu) {
        actions.push({ type: 'follow_up', ...fu, spoken: clause });
        continue;
      }
      const cmd = matchCommand(clause);
      if (cmd) {
        actions.push({ type: 'command', name: cmd });
        continue;
      }

      // Medicines: split the clause at each drug mention.
      const mentions = findDrugMentions(clause);
      if (mentions.length) {
        const prefix = clause.slice(0, mentions[0].start);
        const prefixVitals = parseVitals(prefix);
        if (prefixVitals) actions.push({ type: 'vitals', vitals: prefixVitals.vitals });
        // "Remove the paracetamol", "stop Ibuprofen", "band karo Paracetamol": the cue comes first.
        const prefixRemove = hasPhrase(prefix, REMOVE_CUES);
        // A form word just before a name belongs to that medicine ("syrup Cetirizine"), never to the one before.
        const leads = mentions.map((mention) => {
          const f = new RegExp(`(?:^|\\s)(${FORM_WORD})\\.?\\s*$`, 'iu').exec(clause.slice(0, mention.start));
          return f ? { at: f.index + (f[0].length - f[0].trimStart().length), form: f[1] } : { at: mention.start, form: null };
        });
        mentions.forEach((mention, i) => {
          const end = i + 1 < mentions.length ? leads[i + 1].at : clause.length;
          const segment = clause.slice(mention.start, end);
          if (i === 0 && prefixRemove) {
            actions.push({ type: 'remove_med', generic: mention.drug.generic, spoken: mention.text, ambiguous: mention.ambiguous });
            lastMed = null;
            return;
          }
          const a = buildMedicine(mention, segment, leads[i].form);
          actions.push(a);
          lastMed = a.type === 'add_med' ? a : null;
        });
        continue;
      }

      // "650 nahi 500" / "do nahi teen baar"
      const vc = reValueChange.exec(clause);
      if (vc) {
        const from = /^\d/.test(vc[1]) ? Number(vc[1]) : 2;
        const to = Number(vc[3]);
        const unitWord = (vc[5] || '').toLowerCase();
        let field = 'strength';
        if (vc[2] === 'ml' || vc[4] === 'ml') field = 'dose';
        else if (COUNT_UNITS.includes(unitWord)) field = 'frequency';
        else if (DAY_UNITS.includes(unitWord) || WEEK_UNITS.includes(unitWord) || MONTH_UNITS.includes(unitWord)) field = 'duration';
        actions.push({ type: 'change_value', field, from, to });
        continue;
      }

      const advice = matchDict(clause, ADVICE);
      if (advice.length) {
        for (const en of advice) actions.push({ type: 'advice', text: en, original: clause });
        continue;
      }

      const vit = parseVitals(clause);
      if (vit) {
        actions.push({ type: 'vitals', vitals: vit.vitals });
        const leftover = meaningful(vit.rest);
        const f = leftover ? matchDict(leftover, FINDINGS) : [];
        for (const en of f) actions.push({ type: 'finding', text: en, original: clause });
        continue;
      }

      const findings = matchDict(clause, FINDINGS);
      if (findings.length) {
        for (const en of findings) actions.push({ type: 'finding', text: en, original: clause });
        continue;
      }

      // Bare dosing: belongs to the medicine just named in this sentence, else to the focused one.
      // A bare number right after a medicine that has no strength yet is its strength ("Paracetamol, 500").
      const d = parseDosing(clause, lastMed && lastMed.med.strengthValue == null ? getDrug(lastMed.med.generic) : null);
      const changes = dosingChanges(d);
      // "teen din se bukhar hai" (since), "do din se bukhar hai kya?" (a question): history, never a duration.
      if (reSince.test(clause) || /[?？]\s*$/.test(clause) || hasPhrase(clause, ['kya', 'kay', 'kaay', 'क्या', 'काय'])) {
        delete changes.durationDays;
        delete changes.frequency;
      }
      const onlyTimeWords = !/\d/.test(clause) && !d.food && changes.frequency && hasPhrase(clause, ADVICE_CUES);
      if (lastRepeat && lastRepeat.durationDays == null && changes.durationDays && Object.keys(changes).length === 1) {
        lastRepeat.durationDays = changes.durationDays;
        continue;
      }
      if (Object.keys(changes).length && !onlyTimeWords && !(Object.keys(changes).length === 1 && changes.form)) {
        if (lastMed) {
          Object.assign(lastMed.med, Object.fromEntries(Object.entries(changes).filter(([k]) => lastMed.med[k] == null || k === 'form')));
        } else {
          actions.push({ type: 'update_med', target: null, changes, spoken: clause });
        }
        continue;
      }

      const dx = matchDict(clause, DIAGNOSES);
      if (dx.length && hasPhrase(clause, DIAGNOSIS_CUES)) {
        actions.push({ type: 'diagnosis', text: dx[0], original: clause });
        continue;
      }
      const explicitDx = /(?:diagnosis|nidan|निदान)\s*(?:hai|aahe|is|:)?\s*(.+)/iu.exec(clause);
      if (explicitDx) {
        actions.push({ type: 'diagnosis', text: titleCase(explicitDx[1]), original: clause });
        continue;
      }

      const rest = meaningful(clause);
      if (!rest) continue; // filler such as "nahi", "haan"
      if (hasPhrase(clause, ADVICE_CUES)) {
        actions.push({ type: 'advice', text: null, original: clause });
        continue;
      }
      actions.push({ type: 'note', text: clause });
    }
    // "Cefixime ya cefuroxime 200" never decided: ask which, never save either silently.
    for (const pair of corrected.alternatives || []) {
      const a = actions.slice(sentenceStart).reverse().find((x) => x.type === 'add_med' && x.med.generic === pair[0]);
      if (a) a.med.ambiguous = [...new Set([...(a.med.ambiguous || []), ...pair])];
    }
  }
  return actions;
}

// ---------- patient side ----------
const SYMPTOMS = [
  { en: 'Burning urination', phrases: ['urine mein burning', 'urine me burning', 'urine mein jalan', 'peshab mein jalan', 'peshab me jalan', 'susu mein jalan', 'laghvi la jaljal', 'laghvila jaljal', 'laghvi jaljal', 'लघवीला जळजळ', 'लघवी जळजळ', 'पेशाब में जलन', 'burning urination', 'burning micturition', 'burning while passing urine'] },
  { en: 'Frequent urination', phrases: ['baar baar jaana', 'baar baar jana', 'baar baar peshab', 'bar bar jana', 'vaar vaar laghvi', 'parat parat laghvi', 'बार बार पेशाब', 'वारंवार लघवी', 'frequent urination'] },
  { en: 'Burning in stomach', phrases: ['pet mein jalan', 'pet me jalan', 'pet mein jalan hai', 'potat jaljal', 'पोटात जळजळ', 'पेट में जलन', 'chhati mein jalan', 'chhati me jalan', 'heartburn', 'acidity', 'jalan'] },
  { en: 'Sour belching', phrases: ['khatti dakaar', 'khatti dakar', 'khatte dakar', 'khatti dakaar aati', 'aambat dhekar', 'आंबट ढेकर', 'खट्टी डकार', 'sour belching'] },
  { en: 'Fever', phrases: ['taap', 'tap aahe', 'bukhar', 'bukhaar', 'fever', 'ताप', 'बुखार', 'तापाने'] },
  { en: 'Cough', phrases: ['khansi', 'khaansi', 'khokla', 'khokala', 'cough', 'खोकला', 'खांसी', 'खाँसी'] },
  { en: 'Cold / runny nose', phrases: ['sardi', 'zukam', 'jukam', 'naak beh', 'cold', 'सर्दी', 'जुकाम', 'runny nose'] },
  { en: 'Sore throat', phrases: ['gala dard', 'gale mein dard', 'gale me dard', 'gala kharab', 'ghasa dukhto', 'ghasa dukhtoy', 'ghasa dukhte', 'ghasa dukhtay', 'sore throat', 'घसा दुखतो', 'घसा दुखते', 'गले में दर्द', 'गला खराब'] },
  { en: 'Headache', phrases: ['sir dard', 'sar dard', 'sir mein dard', 'sar mein dard', 'doke dukhi', 'doka dukhte', 'doke dukhte', 'doka dukhto', 'headache', 'सिरदर्द', 'सिर दर्द', 'डोकं दुखतं', 'डोके दुखते'] },
  { en: 'Stomach pain', phrases: ['pet dard', 'pet mein dard', 'pet me dard', 'pot dukhte', 'pot dukhi', 'potat dukhte', 'stomach pain', 'abdominal pain', 'पेट दर्द', 'पेट में दर्द', 'पोट दुखते', 'पोटात दुखते'] },
  { en: 'Vomiting', phrases: ['ulti', 'ultee', 'ultiyan', 'vomiting', 'vomit', 'उलटी', 'उल्टी', 'okari', 'ओकारी'] },
  { en: 'Loose motions', phrases: ['dast', 'loose motion', 'loose motions', 'julab', 'जुलाब', 'दस्त', 'patla sandaas', 'diarrhoea', 'diarrhea'] },
  { en: 'Knee pain', phrases: ['gudghe dukhtat', 'gudghe khup dukhtat', 'gudghyacha dukhna', 'gudgha dukhto', 'gudghe dukhte', 'gudhghe dukhtat', 'ghutno mein dard', 'ghutne mein dard', 'ghutne me dard', 'knee pain', 'गुडघे दुखतात', 'गुडघ्याचं दुखणं', 'घुटनों में दर्द', 'घुटने में दर्द'] },
  { en: 'Difficulty climbing stairs', phrases: ['jina chadhta yet nahi', 'jina chadta yet nahi', 'seedhi nahi chadh', 'seedhiyan nahi chadh', 'जिना चढता येत नाही', 'सीढ़ी नहीं चढ़'] },
  { en: 'Fatigue', phrases: ['thakva', 'thakwa', 'thakan', 'thakaan', 'thakawat', 'weakness', 'kamzori', 'kamjori', 'fatigue', 'tired', 'थकवा', 'थकान', 'कमजोरी', 'कमज़ोरी', 'ashaktpana', 'अशक्तपणा'] },
  { en: 'Dizziness', phrases: ['chakkar', 'chakar', 'gargar', 'dizziness', 'dizzy', 'चक्कर', 'गरगर'] },
  { en: 'Body ache', phrases: ['ang dukhi', 'angdukhi', 'badan dard', 'body pain', 'body ache', 'अंगदुखी', 'बदन दर्द'] },
  { en: 'Reduced appetite', phrases: ['jevan kami', 'jevan kami kela', 'bhook nahi', 'bhuk nahi', 'bhook kam', 'bhuk kami', 'khana kam', 'bhook nahi lagti', 'loss of appetite', 'भूक नाही', 'भूक कमी', 'भूख नहीं', 'जेवण कमी'] },
  { en: 'Breathlessness', phrases: ['saans phool', 'saans lene mein', 'dam lag', 'dhap lagte', 'dhaap lagte', 'breathlessness', 'breathless', 'सांस फूल', 'धाप लागते'] },
];
const NIGHT_WORDS = ['ratri', 'raat', 'raat ko', 'रात्री', 'रात', 'night', 'at night'];

function patientDuration(s) {
  let m = /(\d+)\s*(?:din|dino|dinon|days?|divas|diwas|दिन|दिवस)\s*(?:se|pasun|zale|jhale|zhale|hun|ho gaye|hue|से|पासून|झाले)?/iu.exec(s)
    || /(\d+)\s*(?:divsapasun|divasapasun|divsanpasun|दिवसांपासून|दिवसापासून)/iu.exec(s);
  if (m) return `${m[1]} day${m[1] === '1' ? '' : 's'}`;
  m = new RegExp(`(\\d+)\\s*(?:${alt(WEEK_UNITS)})`, 'iu').exec(s);
  if (m) return `${m[1]} week${m[1] === '1' ? '' : 's'}`;
  m = new RegExp(`(\\d+)\\s*(?:${alt(MONTH_UNITS)})`, 'iu').exec(s);
  if (m) return `${m[1]} month${m[1] === '1' ? '' : 's'}`;
  if (/(?:kaal\s*ratri\s*pasun|kal\s*raat\s*se|काल\s*रात्रीपासून|कल\s*रात\s*से|since last night)/iu.test(s)) return 'since last night';
  if (/(?:kaal\s*pasun|kal\s*se|kaalpasun|कालपासून|कल\s*से|since yesterday)/iu.test(s)) return 'since yesterday';
  if (/(?:aaj\s*pasun|aaj\s*se|आजपासून|आज\s*से|since today|since morning|subah\s*se|sakalpasun)/iu.test(s)) return 'since today';
  return null;
}

/** Patient utterance -> complaint: original text, symptoms, duration and an English summary. */
export function parsePatient(text) {
  const original = String(text ?? '').trim();
  const s = numberize(normalize(original));
  const symptoms = [];
  let rest = s;
  for (const sym of SYMPTOMS) {
    const re = phraseRe(sym.phrases, 'iu');
    const m = re.exec(rest);
    if (!m) continue;
    rest = cut(rest, m);
    let en = sym.en;
    if (en === 'Cough' && hasPhrase(s, NIGHT_WORDS)) en = 'Cough (worse at night)';
    if (en === 'Burning in stomach' && symptoms.includes('Burning urination')) continue;
    symptoms.push(en);
  }
  // "Don mahine zale, thandit jasta dukhtat": pain with no body part named (it was said just before).
  if (!symptoms.some((x) => /pain|ache/i.test(x)) && /(?:^|\s)(?:dukh\p{L}*|dard|pain|दुख\p{L}*|दर्द)(?=[\s,.!?।]|$)/iu.test(rest)) {
    const cold = /(?:thandit|thandi mein|thand mein|in the cold|in winter|थंडीत|ठंड में)/iu.test(s);
    symptoms.push(cold ? 'Pain, worse in the cold' : 'Pain');
  }
  const duration = patientDuration(s);
  let summaryEn = null;
  if (symptoms.length) {
    const list = symptoms.length > 1 ? `${symptoms.slice(0, -1).join(', ')} and ${symptoms.at(-1).toLowerCase()}` : symptoms[0];
    const lowered = list.charAt(0) + list.slice(1).replace(/(?<=, )\w/g, (c) => c.toLowerCase());
    summaryEn = duration ? `${lowered} ${duration.startsWith('since') ? duration : `for ${duration}`}` : lowered;
  }
  return { original, symptoms, duration, summaryEn, language: detectLanguage(original) };
}

// ---------- consent / language ----------
const YES = ['हो', 'होय', 'हां', 'हाँ', 'हा', 'ho', 'hoy', 'haan', 'han', 'haa', 'ha', 'ji', 'jee', 'ji haan', 'theek hai', 'thik hai', 'theek aahe', 'thik aahe',
  'ठीक आहे', 'ठीक है', 'yes', 'yeah', 'yep', 'ok', 'okay', 'chalega', 'chalel', 'चालेल', 'चलेगा', 'sure', 'kar lo', 'kara', 'zaroor', 'jarur', 'जरूर', 'हरकत नाही', 'harkat nahi'];
const NO = ['नाही', 'नहीं', 'नही', 'नको', 'nahi', 'nahin', 'nai', 'nako', 'no', 'nope', 'mat karo', 'mat kijiye', 'नका', 'नको करू', 'मत करो', 'nahi chahiye', "don't"];

/**
 * The consent answer. As parseYesNo, plus how speech-to-text writes a short Marathi / Hindi "हो"
 * ("Oh.", "O", "Hoe", "Hoo", "Who"): only when that is the whole reply, never inside a sentence.
 */
export function parseConsentReply(text) {
  const yn = parseYesNo(text);
  if (yn) return yn;
  const bare = String(text || '').toLowerCase().replace(/[^\p{L}\s]/gu, ' ').trim().split(/\s+/);
  if (bare.length <= 3 && bare.every((w) => ['oh', 'o', 'hoe', 'hoo', 'who', 'hoh', 'ohh'].includes(w))) return 'yes';
  return null;
}

export function parseYesNo(text) {
  const s = normalize(text);
  // "harkat nahi" (no objection) means yes.
  if (hasPhrase(s, ['हरकत नाही', 'harkat nahi', 'koi baat nahi', 'कोई बात नहीं'])) return 'yes';
  if (hasPhrase(s, NO)) return 'no';
  if (hasPhrase(s, YES)) return 'yes';
  return null;
}

const MR_MARKERS = ['aahe', 'ahe', 'aahet', 'zale', 'jhale', 'divas', 'vela', 'kadha', 'sanga', 'ghya', 'dukhto', 'dukhtat', 'dukhte', 'khokla', 'ratri', 'pasun',
  'jevan', 'kela', 'theva', 'kara', 'nako', 'naka', 'majha', 'maza', 'tumhi', 'aamhi', 'khup', 'yeto', 'yete', 'hota', 'hoti', 'sagla', 'fakt', 'kadhi', 'gudghe', 'ghasa',
  // Marathi question words ("he goli kadhi ghyaychi?", "kiti divas?", "chalel ka?")
  'ghyaychi', 'ghyaycha', 'ghyayche', 'ghyaychya', 'jevnachya', 'jevnanantar', 'jevnapurvi', 'nantar', 'kiti', 'kay', 'kasa', 'kashi', 'kuthe', 'chalel', 'pahije', 'shakto', 'shakte', 'aahet'];
const MR_DEVA = ['आहे', 'नाही', 'आहेत', 'झाले', 'दिवस', 'वेळा', 'काढा', 'सांगा', 'घ्या', 'दुखतो', 'दुखतात', 'खोकला', 'रात्री', 'पासून', 'जेवण', 'केला', 'ठेवा', 'करा', 'नको', 'माझा', 'तुम्ही', 'खूप', 'येतो', 'होता', 'सगळं', 'फक्त'];
const HI_MARKERS = ['hai', 'hain', 'mein', 'se', 'ko', 'karo', 'baar', 'nahi', 'kya', 'ye', 'yeh', 'raha', 'rahi', 'ho', 'aur', 'ka', 'ki', 'ke', 'jaana', 'padta', 'leni', 'sahab', 'khaane', 'dawai', 'hafte', 'pehle'];
const HI_DEVA = ['है', 'हैं', 'में', 'से', 'को', 'करो', 'बार', 'नहीं', 'क्या', 'ये', 'रहा', 'रही', 'और', 'का', 'की', 'के'];
const EN_MARKERS = ['the', 'is', 'and', 'for', 'have', 'has', 'my', 'since', 'days', 'pain', 'take', 'should', 'with', 'after', 'before', 'doctor', 'two', 'burning', 'urine'];

/** Language only when the evidence is clear (at least 2 marker words, or Marathi-only letters). */
export function detectLanguageConfident(text) {
  const s = normalize(text);
  const words = s.split(/[^\p{L}\p{M}]+/u).filter(Boolean);
  const count = (list) => words.filter((w) => list.includes(w)).length;
  // One-word consent answers: हो / होय are Marathi, हां / हाँ are Hindi, yes is English.
  if (/^(?:हो|होय|ho|hoy)[.!]?$/iu.test(s)) return 'mr';
  if (/^(?:हां|हाँ|haan|ji haan|जी हां)[.!]?$/iu.test(s)) return 'hi';
  if (/^(?:yes|yeah|okay|ok)[.!]?$/iu.test(s)) return 'en';
  if (DEVANAGARI.test(s)) {
    const mr = count(MR_DEVA) + (/[ळ]/u.test(s) ? 2 : 0);
    const hi = count(HI_DEVA);
    if (mr >= 2 && mr > hi) return 'mr';
    if (hi >= 2 && hi > mr) return 'hi';
    return null;
  }
  const mr = count(MR_MARKERS);
  const hi = count(HI_MARKERS);
  const en = count(EN_MARKERS);
  const best = Math.max(mr, hi, en);
  if (best < 2) return null;
  if (mr === best && mr > hi) return 'mr';
  if (hi === best && hi > mr && hi > en) return 'hi';
  if (en === best && en > hi && en > mr) return 'en';
  return null;
}

export function detectLanguage(text) {
  const s = normalize(text);
  const words = s.split(/[^\p{L}\p{M}]+/u).filter(Boolean);
  const count = (list) => words.filter((w) => list.includes(w)).length;
  if (DEVANAGARI.test(s)) {
    const mr = count(MR_DEVA) + (/[ळ]/u.test(s) ? 1 : 0) + (/(?:चा|ची|चे|ला)(?![\p{L}\p{M}])/u.test(s) ? 1 : 0);
    const hi = count(HI_DEVA);
    return mr >= hi && mr > 0 ? 'mr' : 'hi';
  }
  const mr = count(MR_MARKERS);
  const hi = count(HI_MARKERS);
  const en = count(EN_MARKERS);
  if (mr > 0 && mr >= hi) return 'mr';
  if (hi > en) return 'hi';
  if (hi > 0 && hi >= en - 1 && en < 3) return 'hi';
  return 'en';
}

export { getDrug };
