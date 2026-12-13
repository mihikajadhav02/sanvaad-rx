// Seamless consultation ("automatic speakers"): the doctor and the patient just talk.
// - Every line gets a speaker label from its content (no key needed); uncertain lines say "check speaker".
// - The draft is rebuilt from the whole conversation: each line's effect is kept as an "op", ops are
//   replayed in order from an empty draft, then the doctor's hand edits are replayed last, so an
//   automatic update can never overwrite a field the doctor edited by hand.
// - Flipping a label (or the AI relabelling a line) just re-derives that line's op and rebuilds.
// Pure functions: the route code in visits.js does the I/O.
import { applyActions, addComplaint, emptyDraft, medFieldsFromForm } from './draft.js';
import { parseDoctor, parsePatient } from './parser.js';
import { findDrugMentions } from './drugs.js';
import { normalize } from './text.js';
import { isQuestion } from './questions.js';

// ---------------------------------------------------------------- speaker by content
const W = (list) => new RegExp(`(?:^|[^\\p{L}])(?:${list.join('|')})(?=$|[^\\p{L}])`, 'iu');
// The patient talking about themselves (Hindi / Marathi / English, Roman and Devanagari).
const FIRST_PERSON = W([
  'mujhe', 'mujhko', 'mera', 'meri', 'mere', 'main', 'mai', 'hum', 'humko', 'hamein',
  'mala', 'majha', 'majhi', 'majhe', 'maza', 'mazi', 'maze', 'mi', 'amhala', 'aamhala',
  'i', "i'm", 'im', 'my', 'me', 'myself', 'hoon', 'hun', 'karu', 'karun', 'maine', 'humne',
  'मुझे', 'मुझको', 'मेरा', 'मेरी', 'मेरे', 'मैं', 'हमें', 'मला', 'माझा', 'माझी', 'माझे', 'मी', 'आम्हाला',
  'doctor sahab', 'doctor saheb', 'daktar', 'डॉक्टर साहब', 'डॉक्टर साहेब',
]);
const SYMPTOM_FEELING = W([
  'dard', 'dukh\\w*', 'dukhta\\w*', 'dukhat\\w*', 'taap', 'bukhar', 'bukhaar', 'khokla', 'khansi', 'khaansi', 'jalan', 'thakva', 'thakan',
  'chakkar', 'ulti', 'ultee', 'julab', 'loose motion', 'burning', 'pain', 'fever', 'cough', 'tired', 'vomit\\w*', 'itching', 'khaj', 'sujan',
  'hai', 'aahe', 'aahet', 'hota', 'hoti', 'yeto', 'yete', 'hotay', 'ho raha', 'ho rahi', 'lagta', 'lagti', 'vatta', 'watta',
  'दर्द', 'दुखत\\p{L}*', 'दुख\\p{L}*', 'ताप', 'बुखार', 'खोकला', 'खांसी', 'जलन', 'थकवा', 'चक्कर', 'उलटी', 'उल्टी',
]);
// The doctor: instructions, examination, orders, addressing the patient.
const DOCTOR_WORDS = W([
  'lijiye', 'lo', 'lena', 'khao', 'khaiye', 'khayiye', 'piyo', 'pijiye', 'ghya', 'ghe', 'ghyaa', 'kara', 'karo', 'kijiye', 'karva', 'karvaa', 'karao',
  'take', 'avoid', 'continue', 'stop', 'start', 'rest', 'aaram', 'test', 'tests', 'report', 'follow-?up', 'template', 'likho', 'likh do', 'lihun',
  'tablet', 'tab', 'capsule', 'syrup', 'mg', 'ml', 'injection', 'dose', 'divas', 'din', 'days', 'vela', 'baar', 'times',
  'bp', 'temperature', 'pulse', 'spo2', 'sugar', 'wazan', 'weight', 'gala laal', 'chest clear', 'examination',
  'aapko', 'aap', 'tumhala', 'tumhi', 'tumcha', 'tumchi', 'tumhe', 'you', 'your',
  'kab se', 'kitne din', 'kiti divas', 'kadhi pasun', 'since when', 'how long', 'any allergy', 'allergy aahe ka', 'allergy hai kya',
  'लीजिए', 'लो', 'खाइए', 'घ्या', 'करा', 'करो', 'आप', 'आपको', 'तुम्हाला', 'तुम्ही', 'दिवस', 'वेळा', 'बार', 'गोळी', 'टॅबलेट',
]);
const PATIENT_ONLY = W(['sakta hoon', 'sakti hoon', 'sakta hun', 'sakti hun', 'sakte hain kya', 'chalel ka', 'chalto ka', 'shakto ka', 'shakte ka', 'can i', 'should i', 'dawai mangwa\\w*', 'dawa mangwa\\w*', 'aushadh mag\\w*', 'medicine mangwa\\w*', 'order kar do', 'मंगवा \\p{L}*', 'doctor sahab', 'doctor saheb', 'doctor ji', 'daktar saheb', 'डॉक्टर साहब', 'डॉक्टर साहेब', 'kya karu', 'kay karu', 'kya karun', 'kay karaycha']);
// Taking a medicine already (a patient's current medicine, not an order).
const TAKING = W(['le raha', 'le rahi', 'leta', 'leti', 'kha raha', 'kha rahi', 'khata', 'khati', 'ghet\\w*', "i'm taking", 'i am taking', 'i take', 'i took', 'li thi', 'li hai', 'ghetli', 'ghetla', 'chalu aahe', 'chal rahi', 'चालू आहे', 'ले रहा', 'ले रही', 'घेत\\p{L}*',
  // past: a medicine already taken / given at home is history, said by the patient or family
  'khayi thi', 'khai thi', 'khaya tha', 'kha li', 'liya tha', 'le li', 'diya tha', 'di thi', 'de di', 'dili', 'dila', 'gave', 'given', 'had taken', 'have taken', 'खाई थी', 'दिया था', 'दिली']);
// The doctor asking about the history.
const DOCTOR_QUESTION = W(['kab se', 'kabse', 'kitne din', 'kiti divas', 'kadhi pasun', 'kevha pasun', 'since when', 'how long', 'how many days', 'allergy', 'koi aur', 'aur kuch', 'aani kahi', 'कब से', 'कधीपासून', 'किती दिवस']);
// The patient asking about their medicine.
const MED_WORDS = W(['goli', 'golee', 'dawai', 'dawa', 'davai', 'aushadh', 'tablet', 'medicine', 'syrup', 'गोळी', 'गोली', 'दवाई', 'दवा', 'औषध']);
const ACK_WORD = '(?:theek hai|thik hai|ठीक है|ठीक आहे|theek aahe|thik aahe|ok(?:ay)?|haan|ha|ho|hoy|हाँ|हो|accha|achha|बरं|bara|yes|ji|जी|doctor saheb|doctor sahab|sir)';
const ACK = new RegExp(`^\\s*${ACK_WORD}(?:[\\s.!।,]+${ACK_WORD})*[\\s.!।,]*$`, 'iu');
// An answer: starts with yes / no.
const ANSWER_START = /^\s*(?:haan|ha|ho|hoy|nahi|nahin|nai|nahi ji|naahi|no|yes|हाँ|हो|नहीं|नाही)\b/iu;
// Question words (Hindi / Marathi / English) and a question mark.
const QUESTION = /[?？]\s*$|(?:^|\s)(?:kya|kab|kaise|kitne|kitna|kaun|ka|kay|kasa|kashi|kase|kiti|kevha|kuthe|what|when|how|which|do you|did you|are you|any|क्या|कब|कैसे|कितने|कितना|का|काय|कसा|कशी|कसे|किती|केव्हा|कुठे)(?=\s|[?.,!।]|$)/iu;
// A question particle at the end of a sentence counts as a question mark ("उल्टी जाली का।", "ulti zali ka").
const ENDS_LIKE_QUESTION = /(?:^|\s)(?:ka|kya|na|क्या|का|ना)\s*[.।!]?\s*$/iu;
// Pain words on their own (speech recognition often garbles the body part: "घोडखें खूप दुखतात").
const PAIN = W(['dukh\\w*', 'dard', 'pain', 'ache', 'दुख\\p{L}*', 'दर्द', 'दुःख\\p{L}*']);

/**
 * Who said this? { speaker: 'doctor'|'patient', confident, why, drugs } from the words alone.
 * `rulesActions` (parseDoctor output) is passed in so this stays a pure function of the text.
 */
// The doctor addressing the patient: a greeting, or a name with an honorific ("Kamala-tai", "Irfan bhai",
// "Ramesh-ji"). Patients address the doctor ("doctor sahab"), not themselves.
const GREETING = /^\s*(?:hi|hello|namaskar|namaste|नमस्कार|नमस्ते)\b/iu;
const HONORIFIC = /(?:^|\s)\p{L}+[-\s](?:ji|tai|bhai|bai|kaka|kaku|mavshi|dada|didi|aaji|ajoba|जी|ताई|भाई|बाई|काका|मावशी)(?=[\s,.!?।]|$)/iu;
// Getting on with the examination: "chala, tapasu ya", "let me check", "dekhte hain".
const EXAM_INTENT = /(?:tapasu|tapasto|tapaste|tapasun|तपासू|तपासतो|check kar(?:te|ta|ti|u)|let me (?:check|examine|see)|dekhte hain|dekh leta|dekh lete)/iu;

const THIRD_PERSON = /(?:^|[\s,])(?:the\s+)?(?:patient|pt|pesh?ant|marij|mareez|rugn|पेशंट|मरीज़?|रुग्ण)(?:\s*(?:ko|ne|ka|ki|ke|la|ne|has|had|is|was|complains|c\/o|को|ने|का|की|ला|ने))?(?=[\s,.!।:]|$)/iu;

export function classifySpeaker(text, { rulesActions = [], previous = null, patientName = null } = {}) {
  const t = normalize(String(text || ''));
  const drugs = [...new Set(findDrugMentions(t, { fuzzy: false }).map((m) => m.drug?.generic || m.generic).filter(Boolean))];
  const acts = rulesActions.filter((a) => a.type !== 'note');
  const commands = acts.filter((a) => a.type === 'command');
  const orders = acts.filter((a) => a.type !== 'command');
  let doc = 0;
  let pat = 0;
  const why = [];
  if (ACK.test(t)) return { speaker: previous === 'doctor' ? 'patient' : 'doctor', confident: false, why: 'short reply', drugs: [] };
  if (commands.length) {
    doc += 3;
    why.push('command');
  }
  const STRONG = ['add_med', 'set_med', 'update_med', 'change_value', 'set_value', 'remove_med', 'template', 'repeat_meds', 'tests', 'follow_up', 'document', 'advice'];
  // A change with no medicine named ("2 divas", "ratri") is weak: patients say durations too.
  const strong = (a) => STRONG.includes(a.type) && !(['update_med', 'change_value'].includes(a.type) && !a.target && !a.medId) && !(a.type === 'advice' && !a.text);
  if (orders.some(strong)) {
    doc += 3;
    why.push('order');
  } else if (orders.some((a) => ['vitals', 'diagnosis', 'finding'].includes(a.type))) {
    doc += 1;
    why.push('exam');
  }
  if (DOCTOR_WORDS.test(t)) {
    doc += 1;
    why.push('doctor words');
  }
  const first = String(patientName || '').trim().split(/\s+/)[0];
  const named = first.length > 2 && new RegExp(`(?:^|[\\s,])${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[\\s,.!?।-]|$)`, 'iu').test(t);
  const addresses = (GREETING.test(t) || HONORIFIC.test(t) || named) && !/(?:^|\s)(?:doctor|daktar|डॉक्टर)\b/iu.test(t);
  if (addresses) {
    doc += 4;
    why.push('addresses the patient');
  }
  // Dictation about the patient in the third person ("Patient ko teen din se bukhar hai", "pt has fever").
  if (THIRD_PERSON.test(t)) {
    doc += 4;
    why.push('dictating about the patient');
  }
  if (EXAM_INTENT.test(t)) {
    doc += 2;
    why.push('examination');
  }
  const p = parsePatient(t);
  if (p.symptoms.length) {
    pat += 2;
    why.push('symptoms');
  }
  if (!p.symptoms.length && PAIN.test(t) && !orders.some(strong) && !QUESTION.test(t)) {
    pat += 2;
    why.push('pain');
  }
  if (FIRST_PERSON.test(t)) {
    pat += 2;
    why.push('first person');
  }
  if (PATIENT_ONLY.test(t)) {
    pat += 3;
    why.push('addresses the doctor');
  }
  if (p.symptoms.length && SYMPTOM_FEELING.test(t) && !orders.some((a) => a.type === 'add_med')) pat += 1;
  if (/^\s*(?:doctor|doc|daktar|डॉक्टर|डॉक्टर साहब|डॉक्टर साहेब)(?=[\s,.!।:]|$)/iu.test(t)) {
    pat += 3;
    why.push('addresses the doctor');
  }
  // A symptom said without a question mark is a complaint ("thakva yeto kadhi kadhi"), not a question.
  const asks = (isQuestion(t) || QUESTION.test(t)) && (/[?？]/.test(t) || ENDS_LIKE_QUESTION.test(t) || !p.symptoms.length);
  if (asks && MED_WORDS.test(t) && !DOCTOR_QUESTION.test(t) && !addresses) {
    pat += 4;
    doc -= 3;
    why.push('asks about medicine');
  } else if (asks && !FIRST_PERSON.test(t) && !orders.some(strong)) {
    // Patients ask about their medicines; questions about symptoms and history are the doctor's.
    doc += DOCTOR_QUESTION.test(t) ? 4 : 3;
    pat -= p.symptoms.length ? 2 : 0;
    why.push('history question');
  }
  // "Nahi, do baar" / "nahi, 500": a correction of a dose is the doctor's, even though it starts with "no".
  const DOSING = /(?:^|\s)(?:\d+|ek|do|teen|char|chaar|don|tin|one|two|three)\s*(?:baar|bar|vela|vela|times|mg|ml|tablet|goli)\b|(?:^|\s)(?:once|twice|thrice|1-0-1|1-1-1|0-0-1|1-0-0)\b|^\s*(?:nahi|nahin|no)[,\s]+\d+\s*$/iu;
  const correction = DOSING.test(t) && acts.some((a) => ['update_med', 'change_value', 'set_value'].includes(a.type));
  if (correction) {
    doc += 4;
    why.push('dose correction');
  }
  if (ANSWER_START.test(t) && previous === 'doctor' && !orders.some(strong) && !correction) {
    pat += 3;
    why.push('answers the doctor');
  }
  if (drugs.length && TAKING.test(t)) {
    pat += 3; // "main Metformin le raha hoon": a current medicine, not an order
    doc -= 3;
    why.push('already taking');
  }
  const speaker = doc > pat ? 'doctor' : pat > doc ? 'patient' : previous === 'doctor' ? 'patient' : 'doctor';
  const confident = Math.abs(doc - pat) >= 2;
  return { speaker, confident, why: why.join(', ') || 'no clue', drugs };
}

/** Short acknowledgements ("theek hai", "ok") are said by patients too: never a command when speakers are automatic. */
export const isBareAck = (text) => ACK.test(String(text || ''));

// ---------------------------------------------------------------- ops and replay
const MED_ID_ACTIONS = new Set(['set_med', 'remove_med', 'update_med', 'change_value', 'set_value']);

/** Remember which medicine (by name) each id-based action meant, so a replay can find it again. */
export function portableActions(actions, draft) {
  const byId = new Map(draft.medicines.map((m) => [m.id, m.generic]));
  return actions
    .filter((a) => a.type !== 'command')
    .map((a) => (MED_ID_ACTIONS.has(a.type) && a.medId ? { ...a, _generic: byId.get(a.medId) || null } : { ...a }));
}

function resolve(actions, draft) {
  const out = [];
  for (const a of actions) {
    if (!a._generic) {
      out.push(a);
      continue;
    }
    const m = [...draft.medicines].reverse().find((x) => x.generic === a._generic);
    if (!m) continue; // the medicine is not in the draft any more (e.g. its line was flipped to the patient)
    const { _generic, ...rest } = a;
    out.push({ ...rest, medId: m.id });
  }
  return out;
}

/** Apply one op to the draft (pure). */
export function applyOp(draft, op, ctx) {
  if (op.kind === 'complaint') return addComplaint(draft, op.complaint);
  if (op.kind === 'actions') {
    const focus = op.focusGeneric ? [...draft.medicines].reverse().find((m) => m.generic === op.focusGeneric)?.id || null : null;
    const acts = resolve(op.actions, draft);
    if (!acts.length) return draft;
    return applyActions(focus ? { ...draft, focusMedId: focus } : draft, acts, { ...ctx, mode: op.mode || 'edit' }).draft;
  }
  if (op.kind === 'manual') return applyManual(draft, op.edit, ctx);
  return draft;
}

/** A hand edit, replayed after everything said. Marks what the doctor edited. */
function applyManual(draftIn, e, ctx) {
  let draft = draftIn;
  if (e.op === 'med_update' || e.op === 'med_remove') {
    const med = [...draft.medicines].reverse().find((m) => m.generic === e.generic);
    if (!med) return draft;
    if (e.op === 'med_remove') return applyActions(draft, [{ type: 'remove_med', medId: med.id }], { ...ctx, mode: 'edit' }).draft;
    const { fields: f, errors } = medFieldsFromForm(e.fields, med);
    if (errors.length) return draft;
    draft = applyActions(draft, [{ type: 'set_med', medId: med.id, med: { ...f, ambiguous: f.ambiguous !== undefined ? f.ambiguous : med.ambiguous } }], { ...ctx, mode: 'edit' }).draft;
    const m2 = draft.medicines.find((m) => m.id === med.id);
    if (m2) m2.editedFields = [...new Set([...(m2.editedFields || []), ...Object.keys(e.fields)])];
    return draft;
  }
  if (e.op === 'med_add') {
    if (draft.medicines.some((m) => m.generic === e.med.generic && m.manual)) return draft;
    draft = applyActions(draft, [{ type: 'add_med', med: e.med }], { ...ctx, mode: 'edit' }).draft;
    const m2 = draft.medicines.at(-1);
    if (m2) Object.assign(m2, { manual: true, editedFields: ['all'] });
    return draft;
  }
  if (e.op === 'set') {
    draft = structuredClone(draft);
    draft[e.field] = structuredClone(e.value);
    draft.editedFields = [...new Set([...(draft.editedFields || []), e.field])];
    return draft;
  }
  if (e.op === 'note') {
    draft = structuredClone(draft);
    if (!draft.findings.includes(e.text)) draft.findings.push(e.text);
    return draft;
  }
  if (e.op === 'vitals_merge') {
    draft = structuredClone(draft);
    Object.assign(draft.vitals, e.values);
    draft.vitalsSource = { ...(draft.vitalsSource || {}), ...e.sources };
    return draft;
  }
  return draft;
}

/** The whole draft from the conversation: spoken ops in order, then hand edits. */
export function rebuildDraft(ops, patient, ctx) {
  const live = ops.filter((o) => !o.undone);
  // A visit switched to automatic speakers part-way starts from the draft it had then.
  const base = ops.find((o) => o.kind === 'base');
  let draft = base ? structuredClone(base.draft) : emptyDraft(patient);
  for (const op of live.filter((o) => o.kind !== 'manual')) draft = applyOp(draft, op, ctx);
  for (const op of live.filter((o) => o.kind === 'manual')) draft = applyOp(draft, op, ctx);
  draft.focusMedId = null;
  return draft;
}

/** Which fields changed between two drafts, for the "just changed" highlight. */
export function changedKeys(prev, cur) {
  const keys = [];
  const pm = new Map((prev?.medicines || []).map((m) => [m.id, m]));
  for (const m of cur.medicines) {
    const o = pm.get(m.id);
    if (!o || o.generic !== m.generic) keys.push(`med:${m.id}`);
    else for (const k of ['strength', 'dose', 'frequency', 'durationDays', 'food', 'brand']) if (JSON.stringify(o[k] ?? null) !== JSON.stringify(m[k] ?? null)) keys.push(`med:${m.id}:${k}`);
  }
  for (const k of ['complaints', 'vitals', 'findings', 'diagnosis', 'tests', 'advice', 'followUp', 'documents']) if (JSON.stringify(prev?.[k] ?? null) !== JSON.stringify(cur[k] ?? null)) keys.push(k);
  return keys;
}

const NEGATION = W(['nahi', 'nahin', 'nai', 'nhi', 'naahi', 'nahee', 'no', 'not', 'without', 'नहीं', 'नही', 'नाही', 'नको']);
/**
 * A patient's complaint, ignoring what they deny: "Nahi, ulti nahi zali", "No fever, bas burning"
 * must never put vomiting or fever in the draft. Clauses with a negation are left out.
 */
export function patientComplaint(text) {
  const full = parsePatient(text);
  const clauses = String(text).split(/[,.;।!?]|\s(?:bas|but|par|pan|lekin|magar|fakt|sirf|only)\s/iu).map((c) => c.trim()).filter(Boolean);
  if (!clauses.some((c) => NEGATION.test(c))) return full;
  // "jina chadhta yet nahi" (cannot climb stairs) is a complaint that contains a negation: keep a
  // clause when its symptom needs the negation word; drop it when the symptom is simply denied.
  const negAll = new RegExp(NEGATION.source, 'giu');
  const needsNeg = (c) => {
    const withNeg = parsePatient(c).symptoms;
    const without = new Set(parsePatient(c.replace(negAll, ' ')).symptoms);
    return withNeg.some((x) => !without.has(x));
  };
  const kept = clauses.filter((c) => !NEGATION.test(c) || needsNeg(c)).join(', ');
  const part = kept ? parsePatient(kept) : { symptoms: [], duration: null, summaryEn: null };
  return { ...full, symptoms: part.symptoms, duration: part.duration, summaryEn: part.summaryEn, denied: true };
}

/** The op for one patient line. */
export function patientOp(line) {
  return { kind: 'complaint', lineId: line.id, complaint: patientComplaint(line.text) };
}

export { parseDoctor };
const ORDER = new Set(['tests', 'add_med', 'set_med', 'remove_med', 'document', 'follow_up', 'diagnosis', 'template']);
/** A clear clinical order in the doctor's voice (a medicine, certificate, test, diagnosis, follow-up or template). */
export function isDoctorOrder(text, ctx = {}) {
  try { return parseDoctor(String(text || ''), ctx).some((a) => ORDER.has(a.type)); } catch { return false; }
}
/** The doctor dictating about the patient in the third person ("Patient ko teen din se bukhar hai"). */
export const isAboutPatient = (text) => THIRD_PERSON.test(normalize(String(text || '')));
