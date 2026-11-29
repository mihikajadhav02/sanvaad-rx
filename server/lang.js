// Patient-facing fixed phrases. Phase 3: consent. Phase 4 adds dosing explanations, teach-back,
// pharmacy prompts and the "I'll ask the doctor" line.
// Marathi lines: for native-speaker review.

export const CONSENT_QUESTION = {
  mr: 'आपण बोलणं रेकॉर्ड करू का? फक्त तुमच्या उपचारासाठी.', // for native-speaker review
  hi: 'क्या हम बातचीत रिकॉर्ड करें? सिर्फ़ आपके इलाज के लिए।',
  en: 'May we record this conversation? Only for your treatment.',
};

export const CONSENT_RESULT = {
  yes: { mr: 'धन्यवाद.', hi: 'धन्यवाद।', en: 'Thank you.' }, // mr: for native-speaker review
  no: { mr: 'ठीक आहे. फक्त डॉक्टर बोलतील.', hi: 'ठीक है। सिर्फ़ डॉक्टर बोलेंगे।', en: 'Okay. Only the doctor will dictate.' }, // mr: for native-speaker review
};

/** BCP-47 tag for speech recognition / synthesis. */
export const SPEECH_LANG = { mr: 'mr-IN', hi: 'hi-IN', en: 'en-IN' };

/** The person who answers consent: the patient, or for a child the family member who gives consent. */
export function consentGiver(patient) {
  if ((patient.age ?? 99) < 18) {
    const f = (patient.family || []).find((x) => x.givesConsent) || (patient.family || [])[0];
    if (f) return { name: f.name, relation: f.relation };
  }
  return { name: patient.name, relation: 'self' };
}
