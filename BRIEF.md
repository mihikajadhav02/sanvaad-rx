# Build brief: Sanvaad Rx, a voice-first prescription and patient-record assistant for Indian OPD doctors

You are building a working prototype of a voice-first healthcare product for India. Favour a polished, reliable core over breadth. Work in phases (see the end), commit after each phase, and keep the app runnable at every commit.

Before writing code: read this whole brief, then reply with a short plan (stack, folder layout, phase list) and any questions that would change the architecture. Then start Phase 1 without waiting if nothing is blocking.

The repo already contains `demo-data/seed.json` and `demo-data/DEMO_PATIENTS.md`. Read both first. They define the demo doctor, six queued patients, three templates and three demo pharmacies, and each patient's `demo` block is an acceptance test.

---

## 1. The product in one paragraph

In a busy Indian OPD the doctor has about two minutes per patient and handwrites the prescription. Handwriting is often illegible, patients (often elderly, often unable to read English) leave unsure how to take their medicines, and there is no history, so allergies and past treatment get missed. Sanvaad Rx lets the doctor **speak the consultation** (Marathi, Hindi, Hinglish or English) while the patient describes symptoms in their own language. The app drafts a structured prescription, **reads it back**, lets the doctor **correct it by voice**, **catches safety problems** (allergies, child doses, risky combinations), prints a clean **A4 prescription with generic names in CAPITALS and the brand in brackets**, **explains the dosing aloud to the patient in their language**, checks they understood (**teach-back**), and keeps a one-screen **health card** ("medical resume") for the next visit.

Primary users: general physicians in high-volume clinics in **Pune and Mumbai**, seeing 40+ patients a day. Patients speak **Marathi, Hindi, Hinglish or English**, often mixing languages mid-sentence.

---

## 2. Tech stack (recommended; change only with a good reason)

- Node 22 + Express, port **3000**. Frontend: React + Vite (served by Express) or plain ES modules with no build step. Pick whichever you can make reliable fastest.
- **Storage:** SQLite (`node:sqlite` if available without flags, otherwise `better-sqlite3`) or a JSON file store in `./data`. On first start, if the store is empty, load `demo-data/seed.json`. Provide a **"Reset demo data"** button in settings.
- **AI provider: OpenAI** (`OPENAI_API_KEY`, read from `.env` on the server only; never sent to the browser, never committed). Make every model name an env var with a sensible default, and check OpenAI's current docs for the best current models for each job:
  - `OPENAI_STT_MODEL`: speech-to-text that handles Marathi, Hindi, English and code-mixed speech (e.g. a current `gpt-4o-transcribe`-class model, or `whisper-1`). Pass a short prompt with common drug names and Hinglish/Marathi dosing words to improve accuracy.
  - `OPENAI_LLM_MODEL`: a fast, cheap model for extraction and translation, using structured JSON output.
  - `OPENAI_TTS_MODEL` + `OPENAI_TTS_VOICE`: text-to-speech for readbacks, patient explanations and the MP3 voice note.
- **Speech-to-text, in priority order:**
  1. **OpenAI**, if the key is set: record with `MediaRecorder` in short chunks (or push-to-talk segments), send audio to the server, which transcribes it. Works in every browser, including Firefox.
  2. **Browser Web Speech API** (`webkitSpeechRecognition`), with no key. Chrome and Edge only. Set `lang` per speaker: doctor `en-IN` or `hi-IN`, patient `mr-IN` / `hi-IN` / `en-IN`. Show a clear banner in Firefox/Safari when there is no key: "Voice needs Chrome or Edge without a key. You can still type or use Wispr Flow."
  3. **Wispr Flow / typing:** every transcript box is a normal text field, so Wispr Flow dictation works anywhere. Show a hint: "Using Wispr Flow? Click here and dictate."
- **Text-to-speech:** OpenAI TTS if the key is set, else the browser's `speechSynthesis` (pick the best `mr-IN` / `hi-IN` / `en-IN` voice available; fall back to any voice and show which one is used). Cache generated audio per text so the same line isn't paid for twice.
- **Understanding:** with the key, the LLM turns the transcript into structured JSON (prescription fields, speaker-tagged complaints, English complaint summary, translation of patient voice replies, language detection). **A rule-based parser always runs too**, both as the no-key path and as a fallback if the LLM fails or takes more than 6 seconds. LLM output must be validated against the drug list and pass through the same safety rules. **Safety rules are always plain code, never the LLM.** Anything the patient hears about doses comes from the fixed templates in section 9, not free LLM text.
- **The app must still start and work end to end with no key** (browser speech + rules + browser voices), because other people will run it without my key. Every key-dependent feature shows "key not set" and falls back.
- `/api/health` returns which providers are active (`set` / `not_set`, never values). Show a small status chip in the header: "Voice: OpenAI · Understanding: OpenAI · TTS: OpenAI" or "browser / rules / browser" without a key.

---

## 3. Data model (match `demo-data/seed.json`)

- **Doctor:** name, qualifications, registration number, languages, clinic (name, address, phone, timings).
- **Patient:** id, name, age, sex, phone, blood group, preferred `language` (`mr` / `hi` / `en`), languages, ABHA status, city, pincode, weightKg (children), family members (name, relation, phone, getsMessages, givesConsent), allergies (name, reaction, since), chronic conditions (name, since), current medicines (generic, brand, strength, frequency, food, since, till), vitals history (date, bp, fastingSugar, weightKg, tempF, tsh), visits (date, complaint, treatment, full prescription), pending items (type, text, due), voice replies since last visit (date, text, translation), background (surgeries, family history, lifestyle), consents (timestamp, answer, language).
- **Prescription:** complaints, vitals, diagnosis, medicines (generic, brand, strength, dose, frequency pattern like `1-0-1` or `SOS`, durationDays, food Before/After/Any, notes), tests, advice, follow-up date, safety flags, status (`draft` → `approved`), timer (start, approved), doctor id.
- **Templates:** id, name, trigger phrases, medicines, tests, advice.
- **Documents:** medical certificate, referral letter, lab order (each with patient, doctor, date and content).
- **Access log:** every read or write of a patient record (time, action, patient id).
- **Queue:** today's ordered patient ids with token numbers.

---

## 4. Screens

**A. Doctor workspace (main screen, opens on load).** Three areas on a laptop:
1. **Left: today's queue.** Token, name, language flag and a status chip (waiting / in consultation / done). A "New patient" button.
2. **Centre: the consultation.**
   - One big mic button (tap to toggle listening, or hold for push-to-talk) with a live mic-level meter.
   - A speaker toggle, **Doctor / Patient**, which switches the recognition language.
   - A live transcript with speaker labels and a recording dot.
   - Below it, the editable **prescription draft**: complaints, vitals, diagnosis, a medicines table, tests, advice and follow-up.
3. **Right: the patient's health card** (see section 8).

A header shows the doctor, the clinic, the provider status chip and a **timer** that starts when the patient opens and stops at approval.

**B. Print views** (A4, clean, black and white, `@media print`):
- prescription;
- medical certificate;
- referral letter;
- lab order.

**C. Patient view** (a page or panel the doctor can turn towards the patient; also reachable at `/p/:visitId`):
- dosing explanation in the patient's language;
- a dose chart with sun/sun-high/moon icons for morning, afternoon and night;
- buttons to play the explanation and ask a question by voice;
- the teach-back result;
- a WhatsApp share button.

**D. End-of-day summary** (see section 9).

Design: clean, calm, clinical, large touch targets, readable at arm's length. Devanagari renders properly (use a font with Devanagari support, e.g. Noto Sans Devanagari via a local or bundled font). Works on a laptop first and a tablet second.

---

## 5. The voice flow (the most important part of the product)

All spoken commands work in Hinglish, Marathi or English; handle both Roman script and Devanagari transcripts.

1. **Start:**
   - "Agla patient" / "पुढचा रुग्ण" / "next patient" opens the next patient in the queue and shows their health card.
   - "Naya patient, Mohammed Irfan Shaikh, 34 saal" creates a new patient and adds them to the queue.
   - "Ramesh ka summary" / "रमेशचा सारांश" reads boxes 1, 2, 3 and 5 of the health card aloud in about 20 seconds.
2. **Consent:**
   - The app asks aloud, in the patient's language: Marathi "आपण बोलणं रेकॉर्ड करू का? फक्त तुमच्या उपचारासाठी.", Hindi "क्या हम बातचीत रिकॉर्ड करें? सिर्फ़ आपके इलाज के लिए।", or English.
   - It listens for yes ("हो", "हां", "हाँ", "ho", "haan", "ji", "theek hai", "yes") or no ("नाही", "नहीं", "nahi", "no").
   - Store the answer, the timestamp and the transcript.
   - For a child, the consenting family member answers.
   - If no, switch to **doctor-only dictation** and say so on screen.
3. **Consultation:**
   - Continuous listening, with the doctor/patient toggle.
   - Patient lines go to complaints (keep the original-language text plus an English summary).
   - Doctor lines go to findings, vitals and medicines.
   - Any **voice replies the patient sent since the last visit** pre-fill the complaints, marked "from patient, 27 Nov".
4. **Templates:** "Viral fever template lagao" / "acidity wala template" / "UTI template" loads the template's medicines, tests and advice into the draft.
5. **Repeat:** "Pichli dawai continue karo, teen mahine" copies all current regular medicines with a new duration.
6. **Draft:** "Prescription banao" / "प्रिस्क्रिप्शन बनवा" builds the structured draft; anything missing is highlighted yellow, never invented.
7. **Readback and voice edits:**
   - The app reads each medicine aloud in short Hinglish: "Paracetamol 650, din mein teen baar, paanch din, khaane ke baad. Theek hai?"
   - Until printing, the doctor can edit by voice:
     - "Nahi, do baar" (applies to the medicine just read);
     - "Paracetamol hatao" / "Paracetamol kadha" (remove);
     - "Amoxicillin hatao, Azithromycin 500 roz ek baar teen din" (replace);
     - "Pantoprazole 40 add karo, subah khaali pet" (add);
     - "650 nahi 500" (change strength);
     - "Follow-up 5 tarikh";
     - "Phir se bolo" (repeat the readback);
     - "Ye patient ne kaha tha" (move the last line to the patient).
   - Each change is read back in under 10 words.
   - Nothing is saved without "theek hai" / "ठीक आहे" / "approve" or a tap on **Approve**.
8. **Safety check** before approval (section 6). Red flags are spoken: "Dhyan dein: Ramesh ko penicillin se allergy hai."
9. **Documents by voice:** each makes a printable A4 document prefilled from the visit.
   - "Do din ka medical certificate banao, aaram ke liye";
   - "Orthopaedic ko referral letter banao" / "ऑर्थोपेडिकला रेफरल लेटर बनवा";
   - "CBC aur sugar test likho" (adds to tests and makes a lab order).
10. **Print:** "Print karo" or the Print button. The A4 prescription shows:
    - clinic letterhead, doctor name, qualifications, **registration number**;
    - date, patient name/age/sex, allergies in bold;
    - complaints, vitals, diagnosis;
    - medicines as **GENERIC NAME IN CAPITALS + strength, then the brand in brackets if the doctor said one** (e.g. `PARACETAMOL 650 mg (Dolo 650)`), dose pattern, duration and food timing;
    - tests, advice, follow-up, signature line;
    - footer: "Generic medicines with the same salt and strength may be used."
11. **Patient explanation:** after approval the app speaks dosing to the patient slowly in their language. For example, in Marathi: "पॅरासिटामॉल, जी डोलो नावाने मिळते: सकाळी, दुपारी आणि रात्री एक-एक गोळी, जेवणानंतर, पाच दिवस." Use fixed, reviewed templates (section 9), never free LLM text, for anything the patient hears about doses.
12. **Teach-back:**
    - The app asks the patient one question about the most important medicine, e.g. Marathi "ही गोळी दिवसातून किती वेळा घ्यायची?".
    - It checks the spoken answer against the prescription and accepts numbers or words in any of the three languages.
    - It shows ✓ understood or ✗ (then repeats the explanation once).
    - Store the result on the visit; the day summary counts it.
13. **Share:**
    - Generate the patient message in their language (text plus the dose chart) and a WhatsApp share link (`https://wa.me/<phone>?text=...`) for the patient and any family member with `getsMessages: true`.
    - With the OpenAI key, also generate an MP3 voice note and offer a download link.
    - Real WhatsApp Business sending is out of scope for now.
14. **Patient question** (patient view or panel): the patient asks by voice, e.g. "Ye goli khaane se pehle leni hai ya baad mein?" / "ही गोळी कधी घ्यायची?". Answer **only from this patient's approved prescription** using fixed templates. Anything else gets "Yeh sawaal main doctor ko bhej deti hoon" and is added to the patient's pending items.
15. **Pharmacy (optional step):**
    - The patient says "Dawai mangwa do".
    - The app asks for the pincode by voice and shows the demo pharmacies from the seed with distance, delivery and ETA.
    - The patient picks by name or number ("doosra", "Jan Aushadhi").
    - It shows "Order sent (demo)".
    - The doctor never chooses the pharmacy or sees any fee.
16. **Next patient:** "Agla patient" saves everything, updates the health card (new medicines, vitals, visit line, pending follow-up), and opens the next token.

**Every one of these steps must also be possible with buttons and typing**, and the whole flow must work end to end with no keys in Chrome.

---

## 6. Safety rules (plain code in `server/safety.js`, unit tested)

- **Allergy:** a medicine matches a recorded allergy, by drug or class, e.g. penicillin covers amoxicillin, amoxicillin + clavulanic acid, ampicillin and cloxacillin; sulfa covers cotrimoxazole. **Red; approval is blocked** until the doctor removes the medicine or overrides with a spoken or typed reason.
- **Child dose:** if the patient is under 12, check mg per kg per dose against a simple table, e.g. paracetamol 10–15 mg/kg per dose (max 4 doses a day) and ibuprofen 5–10 mg/kg per dose. Above the range → red with the suggested range ("22 kg → 220–330 mg per dose"). If there is no weight, ask for it.
- **Elderly + NSAID:** age 65 or over with ibuprofen, diclofenac, aceclofenac or mefenamic acid → amber.
- **Interactions** (small curated list, amber or red with the reason):
  - aspirin or clopidogrel or warfarin + an NSAID → bleeding risk;
  - warfarin + metronidazole or ciprofloxacin;
  - clopidogrel + omeprazole;
  - atorvastatin + clarithromycin.
- **Duplicates:** the same generic twice (Dolo + Crocin) → red. The same class twice → amber.
- **Dose sanity:** strength or frequency above a per-drug maximum → red. A missing strength, frequency or duration → yellow "please confirm", never filled in by guessing.
- **Ambiguous drug name:** if fuzzy matching finds two close drugs (Cefixime / Cefuroxime, Losartan / Lasix), ask "Cefixime ya Cefuroxime?" and block approval until answered.
- Flags show next to the medicine row, are spoken for red flags, and are saved with the visit.
- Disclaimer on screen: "Drafting aid only. The doctor checks and signs every prescription."

---

## 7. Health card ("medical resume"), one screen, boxes of 3–5 bullets

- **Header:** name, age, sex, blood group, languages, ABHA status, phone, last visit date, family contact.
- **Box 1 · Alerts (red):** allergies with reaction; chronic conditions with year.
- **Box 2 · Current medicines:** generic (brand), strength, frequency, since/till.
- **Box 3 · Vitals trend:** the last 5 BP, sugar and weight readings as tiny sparklines, labelled improving / worsening / stable. TSH etc. if present.
- **Box 4 · Recent visits:** date, complaint, treatment (one line each, last 3–5).
- **Box 5 · Pending:** follow-ups, tests not done, unanswered patient questions, and **patient voice replies since the last visit** (original text plus translation).
- **Box 6 · Background:** surgeries, family history, lifestyle.

It updates automatically after each approved visit. "Ramesh ka summary" reads boxes 1, 2, 3 and 5 aloud.

---

## 8. End-of-day summary

"Aaj ka summary" / "आजचा सारांश" (or a button) shows and speaks:
- patients seen and average prescription time (from the timers);
- allergies caught and safety warnings raised;
- certificates, referrals and lab orders made;
- teach-back pass rate;
- overdue follow-ups and tests (e.g. Ramesh's HbA1c, Kamala's lipid profile).

---

## 9. Parser and language handling (`server/parser.js` or shared module, unit tested)

Handle Roman-script Hinglish/Marathi **and** Devanagari transcripts (browser speech for `hi-IN` / `mr-IN` returns Devanagari).

- **Drug list:** about 60 common Indian OPD generics with class, usual strengths, unit, per-drug maximums, and **brand → generic aliases** (Dolo/Crocin/Calpol → Paracetamol, Augmentin/Clavam → Amoxicillin + Clavulanic Acid, Azee → Azithromycin, Pan/Pantocid → Pantoprazole, Telma → Telmisartan, Glycomet → Metformin, Amlong → Amlodipine, Ecosprin → Aspirin, Clopilet → Clopidogrel, Atorva → Atorvastatin, Thyronorm → Levothyroxine, Cetzine → Cetirizine, Domstal → Domperidone, Niftran → Nitrofurantoin, Brufen → Ibuprofen, and so on). Keep the brand the doctor said.
- **Fuzzy matching:** normalise, transliterate Devanagari to Latin (e.g. "पैरासिटामोल" → paracetamol), compare consonant skeletons plus edit distance, and only match words of 4 or more letters. Below the confidence threshold or with two close candidates → ask, never guess.
- **Numbers:** digits plus words in Hindi, Marathi and English, Roman and Devanagari: ek/एक, do/don/दो/दोन, teen/तीन, char/चार, paanch/paach/पांच/पाच, chhe/saha/छह/सहा, saat/सात, aath/आठ, nau/nau/नौ/नऊ, das/daha/दस/दहा, pandrah/पंधरा, bees/vees/बीस/वीस, tees/तीस, chaudah/चौदा… Also "saade chhe sau" = 650, "paanch sau" = 500, "dhai sau" = 250, and decimals ("100.4", "saade 6 ml" = 6.5).
- **Frequency to pattern:**

  | Words (Roman or Devanagari) | Pattern |
  |---|---|
  | teen baar, teen vela, तीन बार, तीन वेळा, thrice, TDS, TID | `1-1-1` |
  | do baar, don vela, दो बार, दोन वेळा, subah-shaam, सकाळ-संध्याकाळ, twice, BD, BID | `1-0-1` |
  | ek baar, roz ek, एक वेळा, once, OD | `1-0-0` |
  | subah / सकाळी only | `1-0-0` |
  | dopahar / दुपारी only | `0-1-0` |
  | raat ko, ratri, रात्री, HS, at night | `0-0-1` |
  | char baar, QID | `1-1-1-1` |
  | zarurat pe, garaj lagli tar, SOS, as needed | `SOS` |
  | hafte mein ek baar, aathvadyatun ekda, weekly | `Weekly` |

  Explicit `1-0-1` style patterns are accepted as spoken.
- **Duration:** "paanch din / paach divas / पाच दिवस / 5 days / do hafte (14) / ek mahina, teen mahine (30/90)".
- **Food:** "khaane ke baad / jevnanantar / जेवणानंतर / after food" → After; "khaane se pehle / jevnapurvi / khaali pet / उपाशीपोटी / empty stomach / before food" → Before.
- **Vitals:**
  - BP `\d{2,3}/\d{2,3}`;
  - temperature ("temp 100.4", "taap 101", "ताप 101");
  - pulse;
  - sugar ("sugar 180", "fasting 128");
  - weight ("wazan 22 kilo", "वजन 22").
- **Follow-up:** "teen din baad follow-up", "5 tarikh", "paach divsanni", "after one week".
- **Tests:** CBC, sugar (fasting/PP), HbA1c, lipid profile, LFT, KFT, TSH, Vitamin D, urine routine, chest X-ray, ECG, dengue NS1, malaria, Widal, with Devanagari variants.
- **Symptoms** for the English complaint summary: fever/bukhaar/taap/ताप/बुखार, cough/khansi/khokla/खोकला/खांसी, cold/sardi/सर्दी, sore throat/gala dard/घसा दुखतो, headache/sir dard/doke dukhi, stomach pain/pet dard/पोट दुखी, acidity/jalan/khatti dakaar, vomiting/ulti/उलटी, loose motions/dast/जुलाब, burning urination/जळजळ, knee pain/gudghe dukhtat/गुडघे दुखतात, fatigue/thakva/थकवा, dizziness/chakkar/चक्कर. Include the duration ("teen din se", "don divsapasun", "since 2 days").

**Patient-facing templates** (fixed, in `server/lang.js`), for Marathi, Hindi and English:
- each frequency pattern, e.g. `1-0-1` → mr "सकाळी आणि रात्री एक-एक", hi "सुबह और रात एक-एक", en "one in the morning and one at night";
- food timing, duration and syrup amounts in ml;
- "known as <brand>" phrasing;
- the consent question;
- the teach-back questions and accepted answers;
- pharmacy prompts;
- "I'll send this question to the doctor".

Mark Marathi lines "for native-speaker review" in a comment.

---

## 10. Demo mode (so anyone can see it working, even without a microphone)

- On the workspace, add **"Play sample visit"** buttons for each seeded patient. Each one streams that patient's `demo` lines from `seed.json` into the transcript as if spoken (patient and doctor turns, about 40 ms per character), then runs the real pipeline: parse, safety, readback (TTS), correction, approval, print preview, explanation and teach-back with a simulated correct answer.
- The six seeded patients must each produce exactly the outcome in their `demo.expected` field. Treat these as acceptance tests: add an automated test that runs each sample through the parser and safety rules and checks the expected flags and medicines.
- "Reset demo data" restores the seed.

---

## 11. Privacy (show it in the UI)

- Spoken consent is recorded before any patient audio.
- **Raw audio is never stored:** it is transcribed and discarded. Note in the settings screen that audio goes to OpenAI (with the key) or Google (Chrome's built-in speech) for transcription, and that a production deployment would use an India-hosted provider and a signed data-processing agreement.
- Patient records are kept in the local store/volume; every read and write goes to an access log shown in settings.
- A patient's record can be exported as JSON ("Mera record bhejo" / button).
- No data is sold or shared; the pharmacy step only sends the medicine list to the pharmacy the patient chose.
- All demo data is fictional.

---

## 12. Tests

- `npm test` must run without any API keys and cover:
  - parser: Hinglish, Marathi and Devanagari numbers, frequencies, durations, brands;
  - safety rules;
  - voice-correction commands;
  - patient templates;
  - the six seed scenarios.
---

## 13. Phases (commit after each; the app runs after each)

1. **Skeleton:** Express, frontend shell, health endpoint, seed loading, the queue and the health card rendering from the seed. Starts with no API keys.
2. **Parser + safety + tests:** the rule-based parser, drug list with brands, safety rules, unit tests, seed-scenario tests passing.
3. **Voice loop:** browser STT/TTS, mic button, push-to-talk, level meter, speaker toggle, consent, consultation transcript, "Prescription banao", readback, voice corrections, approval, the timer.
4. **Outputs:** A4 prescription print, certificate, referral, lab order, patient explanation in mr/hi/en, teach-back, WhatsApp share, patient question answering, pharmacy demo, templates, "continue medicines", "agla patient", day summary, sample-visit buttons.
5. **OpenAI providers:** OpenAI speech-to-text, LLM extraction with validation and fallback, TTS with caching, status chip. Test each with and without the key.
6. **Polish:** UI pass, empty and error states, final end-to-end check of all six seed visits.

After each phase, tell me what works, what's left and anything I need to test in the browser. Ask me before adding a new dependency that needs a paid key.
