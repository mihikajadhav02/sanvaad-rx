# Sanvaad Rx

[![CI](https://github.com/mihikajadhav02/sanvaad-rx/actions/workflows/ci.yml/badge.svg)](https://github.com/mihikajadhav02/sanvaad-rx/actions/workflows/ci.yml)

**Voice-first prescriptions for busy Indian OPDs.** The doctor and the patient talk as usual, in Marathi, Hindi, Hinglish or English. Sanvaad Rx labels who said each line, fills in a structured prescription draft, checks it with fixed safety rules, and hands the patient a clean A4 prescription with generic names in capitals. The patient also gets an explanation in their own language and a page on their phone, and the medical shop they name gets their prescription on WhatsApp. Each patient keeps a one-screen health card for the next visit.

**Who it's for:** general physicians in high-volume clinics who handwrite a prescription in about two minutes per patient, and their patients, who are often elderly and often can't read English. The demo clinic is in Kothrud, Pune (`demo-data/seed.json`).

Live demo: https://sanvaad-rx.onrender.com  
Product page: https://sanvaad-rx.onrender.com/about  
Demo video: https://youtu.be/DDIC7P8Ri2Q  
Pitch deck, as submitted on 13 December (20 slides): [docs/Sanvaad-Rx-pitch-deck.pdf](docs/Sanvaad-Rx-pitch-deck.pdf) · a shorter version: docs/Sanvaad-Rx-pitch-deck.pptx  
Demo script and Q&A prep: docs/PITCH-PREP.md  
How the code fits together: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

This is a prototype, and a drafting aid only: the doctor checks and signs every prescription. All patients, numbers and records in this repo are fictional.

## Why I built this

I went to Pune and sat with doctors there. Many of them have already moved off handwriting: they pick medicines from drop-downs in prescription software, print the result and hand it to the patient. Their patients come from the city and from the villages around it.

The printout fixes one problem, legibility. It leaves three others:

- **It still takes the doctor's time.** Clicking through drop-downs and typing during a two-minute consult is slower than writing, and the doctor is looking at the screen, not at the patient.
- **It isn't in the patient's language.** The print is the same English sheet for everyone. There is no Marathi or Hindi line, and nothing a patient who can't read English can follow.
- **So the patient still doesn't understand it.** Most walk out not knowing what to take and when, and depend on whoever is at the chemist's counter to explain it.

That is why voice fits here. The doctor and patient are already talking, in Marathi, Hindi or Hinglish. Sanvaad Rx turns that conversation into the prescription, so the doctor types nothing, and it gives the patient the same prescription spoken and written in their own language.

Three doctors at a government hospital OPD in Aurangabad also used the prototype with real patients on 12 and 13 December; what they said and what changed is under [What changed after doctor feedback](#what-changed-after-doctor-feedback-1213-december).

## The problem in numbers

| | | Source |
|---|---|---|
| **~2 minutes** | average primary-care consultation in India | Irving et al., BMJ Open 2017 (review of 67 countries) |
| **17.6%** (about 1 in 6) | handwritten prescriptions illegible in an audit at a rural tertiary hospital in Western Maharashtra | Australasian Medical Journal, 2011 |
| **37%** | of OPD patients understood their prescription poorly; only 20% understood it fully. Patients asked for prescriptions in their own language, with pictures | Das, Kotal and Chatterjee, Indian J Pharmacol 2025;57:83-9 (380 patients, Kolkata) |

Each figure is from one study, so treat it as an indication, not a national rate.

## Who it is for, and how big that is

- **The doctor (pays):** private general physicians and polyclinic doctors, starting in Pune and Mumbai, who speak Marathi or Hinglish with English drug names.
- **The patient (benefits):** often elderly, often unable to read an English slip, with a son or daughter who manages the medicines.

| | | Source |
|---|---|---|
| **13.86 lakh** | registered allopathic doctors in India | NMC data, Rajya Sabha reply, 18 March 2025 |
| **1.43 lakh** | doctors with a renewed registration in Maharashtra, of about 2.1 lakh registered | Maharashtra Medical Council (Free Press Journal, May 2026) |
| **43%** | of ailments in India are treated by private doctors and clinics | MoSPI, NSS 75th round (2017-18) |
| **50 → 1,000** | 50 pilot clinics in Pune and Mumbai, then 1,000 paying doctors (0.7% of Maharashtra's active doctors) | our target |

## How doctors solve this today

| Today | What it does | What it leaves out |
|---|---|---|
| Handwriting | Free and fast for the doctor | Illegible, no history, no safety check |
| Drop-down prescription software with a printout | Legible | Typing time, English only, no explanation for the patient |
| EkaScribe (Eka Care) | Ambient scribe, 10+ languages, about ₹1,499–1,999 a month | Output is built for the doctor |
| HealthPlix HALO | Prescription from the conversation, inside an EMR, about ₹12,000 a year | Needs the whole EMR |
| Augnito | Dictation and scribe for hospital groups | Built for large hospitals |
| **Sanvaad Rx** | Voice visit, safety rules in plain code, spoken explanation for the patient, health card | |

Competitor prices are from vendor pages in November 2026 and change. "Leaves out" means not their main feature, not proof that it is absent. HealthPlix reports 14,000+ doctors (self-reported), which is about 1% of India's doctors.

## Pricing (planned, not charged today)

| Plan | Price | What it includes |
|---|---|---|
| **Free** | ₹0 | Browser speech and the rules parser, printed prescriptions, up to 20 visits a day |
| **Pro**, per doctor | ₹2,499 a month | Best-quality voice in Marathi, Hindi and English, health cards, templates, documents, WhatsApp explanations |
| **Clinic** | ₹5,999 a month | Up to 3 doctors plus the front desk, a shared queue and the day summary |

- Revenue is the subscription only. Doctors never earn from pharmacy orders, and patient data is never sold.
- AI cost for a busy doctor (60 patients a day, every AI feature on) is about ₹40–50 a day, from OpenAI and Sarvam AI pricing pages in November 2026. That is our estimate.
- 1,000 doctors on Pro is about ₹3 crore a year. The prices are untested; the pilot is where they get tested.

## What we don't know yet

- How accurate it is in a real, noisy OPD. The eval sentences are written, not recorded in a clinic.
- Whether doctors will pay ₹2,499 a month.
- Whether patients open the phone page and take their medicines correctly.
- Whether the patient-facing Marathi is right; it still needs native-speaker review.
- How regulators (CDSCO) would classify the safety alerts. Today it is a drafting aid that the doctor signs.
- Whether e-pharmacies will open their APIs to a clinic tool.

## Screenshots

| | |
|---|---|
| ![Ramesh's workspace: Amoxicillin flagged red for his penicillin allergy](docs/screenshots/a-workspace-penicillin-flag.png) **Workspace**: each line is labelled Doctor / Patient from its words (tap to flip), the draft fills itself, and Amoxicillin is red because Ramesh is allergic to penicillin. | ![A4 prescription: PARACETAMOL 650 mg (Dolo 650), allergy box, Marathi line and dose chart under each medicine, QR code](docs/screenshots/b-prescription-a4.png) **A4 prescription**: generic capitals, allergy box, a line in the patient's language and a picture dose chart under each medicine, QR code. |
| ![Marathi patient view: refill alert, question box and the WhatsApp message](docs/screenshots/c-patient-view-marathi.png) **Patient view in Marathi**: refill alert, a question box, and the WhatsApp message with the shop the patient named. | ![Health card](docs/screenshots/d-health-card.png) **Health card**: alerts, current medicines with refill estimates, vitals trends, recent visits, pending items. |
| ![Hand to patient panel: Print, WhatsApp, QR code, Send to Shree Medical and Explain to the patient](docs/screenshots/g-hand-to-patient.png) **Hand to patient**, after confirmation: Print · WhatsApp · QR, the shop the patient named with **Send to <shop>**, and Explain to the patient. | ![Patient page on a phone](docs/screenshots/f-patient-page-phone.png) **The patient's phone** (from the QR code): big text, play buttons, picture dose chart. |
| ![Confirmation card before printing or sending](docs/screenshots/e-confirm-card.png) **Confirmation card**: nothing prints or sends until the doctor confirms. | |

Screenshots a, b, d, e and f predate the 12 December changes below (alert tiers, AI suggestion chips).

## Run it

```sh
docker compose up --build          # http://localhost:3000
```

Without Docker (Node 22+):

```sh
npm install && npm start           # http://localhost:3000
```

No `.env` file or key is needed: without a key the app uses browser speech (Chrome / Edge), the rules parser and browser voices. To use OpenAI, copy `.env.example` to `.env` and set `OPENAI_API_KEY`; both `npm start` and `docker compose` pick it up.

### Tests and the accuracy eval

```sh
npm test                           # 381 tests in 60 files under test/, no key needed (node:test); 340 when the deck was submitted
npm run eval                       # accuracy eval, rules parser, both sets; exits 1 if any wrong drug is saved
npm run eval -- --set main         # main set only (eval/cases.json)
npm run eval -- --set heldout      # held-out set only (test/eval/heldout.json)
npm run eval -- --openai           # also scores OpenAI understanding (uses your key, costs money)
N=30 npm run test:repeat           # run the whole suite N times to catch flaky tests
```

- The test helper (`test/helpers/server.js`) sets `SANVAAD_SKIP_DOTENV=1`, so `.env` is not loaded and the server tests run as if no key were configured.
- `npm run eval` rewrites the "Latest run" date in `eval/RESULTS.md` and `eval/RESULTS-heldout.md`; a run without a key keeps the last OpenAI section as it was.
- CI (`.github/workflows/ci.yml`) runs `npm ci`, `npm test` and `npm run eval` on every push, with no keys.

## Try it without a microphone

- **Take a 2-minute tour** on the home screen walks through the queue, a visit, a safety flag, the confirmation card, the patient's view, the health card and the day summary.
- **▶ Sample visit** (on the home screen, or ▶ next to a patient in the queue) types that patient's lines as if spoken and runs the real pipeline. The lines play in pre-recorded AI voices (Sarvam Bulbul v3, shipped in `public/audio/samples/`), so no key is needed.
- Or type your own lines and press Enter, the doctor's and the patient's in any order. Typed lines go through the same pipeline as speech.

[JUDGES.md](JUDGES.md) lists what to click and sentences to try.

## A visit, step by step

A visit goes **Consent → Talk → Review → Hand over**.

1. **Consent.** The app asks aloud in the patient's language (for a child, the family member who gives consent). Nothing is live until consent; a "no" switches to doctor-only dictation.
2. **Talk.** With **Automatic speakers (beta)**, the default, the mic stays on for the consultation and each line is labelled doctor or patient from its words. Every label is a one-tap flip. With a key, one AI call re-checks the labels of the whole conversation after each pause, and a relabelled line is marked "(AI)". Settings can turn automatic speakers off, which brings back a Doctor / Patient toggle.
3. **Review.** The draft (complaints, vitals, diagnosis, medicines, tests, advice, follow-up) is rebuilt after every line. The doctor's hand edits are replayed last, so an automatic update never overwrites them. Fix anything by tap, dropdown, typing or voice ("Nahi, do baar", "Paracetamol hatao", "650 nahi 500", "Undo karo").
4. **Approve → confirm.** **Approve** opens a confirmation card with a one-line spoken summary. Nothing prints, downloads or sends until it is confirmed, and the server refuses to print, make a PDF or share an unconfirmed visit.
5. **Hand over.** Print, PDF (made on the server with pdfkit, with Noto Sans Devanagari embedded), WhatsApp, a QR code to the patient's page `/p/<visitId>`, **Medicines from which shop?** (the patient names it; see [Pharmacy](#pharmacy)), and **Explain to patient**: the explanation in the patient's language, built from fixed templates, never free AI text.

**The bottom bar** is a small pill: ℞ (its dot shows voice status; hover for details), **Find patient**, Questions, ? (how to use), Settings, and one coloured **Next patient** button showing the next token (same as saying "Agla patient"). **Find patient** (or press `/`) searches everyone on record by name, phone or token, not only today's list; on a phone it sits at the top of the Queue tab. Opening someone from an earlier day adds them to today's list.

**Under the hood** (folded at the bottom of Settings) shows which steps are ours and which use an API, how each line of the visit was understood, and a **Rules only** switch that keeps the AI out of understanding.

## What changed after doctor feedback (12–13 December)

Three doctors at a government hospital OPD in Aurangabad used the prototype with real patients on 12 and 13 December, and said there were too many warnings, that it should suggest rather than edit, and that a few other things were wrong. These are the changes, each with the code and tests that hold it.

### 1. Alert tiers: red interrupts, amber stays quiet

Every safety flag now has one of three tiers (`server/safety.js`, `test/alert-tiers.test.js`):

| Tier | Shown as | Blocks Approve? |
|---|---|---|
| **Red** (⛔ Must fix) | A pop-up for the doctor only, one alert at a time, with a soft chime and no words. It also stays by the medicine. | Yes, until the medicine is changed or removed, or overridden with a reason |
| **Yellow** (✎ Fill in) | Quietly by the row: a missing strength, frequency or duration, or a child's weight. Nothing is guessed. | Yes |
| **Amber** (⚠ Check) | Folded into one line by the medicines ("⚠ 2 checks"). The red pop-up only counts them. | No |

- Each red alert pops up once per visit (`freshAlerts` in `server/visits.js`).
- Every flag carries a **why**: the rule's name (`RULE_NAME`) and where the data came from, for example *patient record: allergies* or *weight 22 kg (from record, 30 Nov)*. The visit screen shows only the alert message; the source is shown when the doctor overrides an alert, and the rule's name in **Settings › Under the hood**.
- Alerts are never spoken in front of the patient, unless the doctor turns on Settings → **Read safety alerts aloud** (off by default).

### 2. Suggest, don't edit

- **AI changes to a medicine already prescribed become a chip.** When OpenAI reads a line as changing or removing a medicine already on the draft, and the rules parser's literal reading of that line does not make that change, the draft keeps what was said. An **AI suggestion** chip shows the change ("Change Paracetamol to 500 mg, 1-0-1 · Now: …") with **Use** and **Keep mine** (`splitAiEdits` in `server/understanding.js`, `test/suggest-not-edit.test.js`). New medicines and rules-only understanding are never held back.
- **A medicine already taken is history, not a prescription.** "Dolo li thi", "Crocin khayi thi", "Calpol diya tha" and "I took a Crocin" add nothing to the prescription (`HISTORY_TAKEN` in `server/parser.js`).
- **A patient line never adds a medicine.** A medicine the patient mentions asks the doctor: **Add to prescription** or **Current medicine**.
- **Only clinical content goes on the prescription.** A line that isn't understood stays in the transcript; it is not copied onto the prescription as a note.

### 3. Emergency signs are acute only

Danger signs are a fixed word list in Marathi, Hindi and English, checked before any AI (`server/emergency.js`): chest pain, breathlessness, fainting, severe bleeding, stroke signs and seizure. Negations such as "seene mein dard nahi hai" are not flagged.

- **Acute** (for example "chest pain since morning", or "saans phool rahi hai, baithe baithe bhi"): a red **DANGER SIGN** banner for the doctor with a chime. The patient's page says *call 108 now or go to the nearest hospital* in their language, with a 📞 108 button. A question that contains a danger sign gets that message first, never an answer from the prescription.
- **On effort only** (breathlessness or chest pain while climbing stairs or walking, with no at-rest words): a quiet amber "Check" note for the doctor. There is no 108 message, no chime, and nothing on the patient's side.
- It is a word list that errs towards telling the doctor. It is not a diagnosis and gives no medical advice.

### 4. "Add to my medicines"

A name that isn't in the medicine list is a red "Known medicines list" alert. An unknown name never edits another medicine on the draft. If the doctor is sure, **Add to my medicines** saves it (`POST /api/vocabulary` with `own: true`), and it is not flagged again on this visit or later ones (`test/visits.test.js`).

Such a medicine has no dose rules, so it raises no false dose alerts. Allergy and interaction checks need a known drug class, so they don't apply to it either. These medicines are listed in Settings → **My medicines and spellings**, beside the doctor's own spellings that map to a listed medicine.

### 5. Consent wording

"Record" frightened a patient, so the consent question is now short and plain. It says the app listens, and adds nothing to worry about (`CONSENT_QUESTION` in `server/lang.js`):

- en: *"The doctor uses a helper that listens and writes your prescription. Is that okay?"*
- hi: *"डॉक्टर एक सहायक इस्तेमाल करते हैं, जो सुनकर आपकी पर्ची लिखता है। ठीक है?"*
- mr: *"डॉक्टर एक सहाय्यक वापरतात, जो ऐकून तुमची चिठ्ठी लिहितो. चालेल ना?"* (marked for native-speaker review)

If the patient answers with a question about recording ("recording to nahi hogi na?"), it is never read as yes or no. Nothing is recorded and nothing is spoken; the doctor answers.

## Added on 13 December

Each of these is on `main`, with tests.

**The doctor's day**

- **Home screen.** The first screen shows today, one **Open next patient** button, patients' questions waiting for an answer, Settings, and the tour and sample visit for a new user. Home is the first item in the bottom bar.
- **Find patient** (or press `/`) searches everyone on record by name, phone or token, not only today's list.
- **Next patient** opens the first waiting patient after the one on screen.
- **Remove a patient from today's list** with a right-click (long-press on a phone). A patient with nothing approved is deleted; anyone with a past visit only leaves today's list and keeps their record.
- **History on demand.** A line under the patient's name previews the last visit, past visits and regular medicines, with a **Show history** button. The visit screen puts vitals, diagnosis, tests and advice beside the medicines, so there is less scrolling.

**During the visit**

- **Add an allergy mid-visit**, by voice from the doctor or the patient ("isko sulfa se allergy hai", "allergic to penicillin", "पेनिसिलिनची ऍलर्जी आहे") or by tap (History › Alerts › **+ Add allergy**). It is saved to the patient's record and the open prescription is re-checked at once, so a new red alert appears straight away. Questions, negatives, "allergic rhinitis" and a medicine given *for* an allergy record nothing.
- **Swap a medicine by voice:** "X ki jagah Y", "X ke badle Y", "X ऐवजी Y", "instead of X give Y" replace X with Y.
- **Your own templates.** Settings › **Templates** adds, edits and deletes templates: a name, extra phrases to say it by, medicines, tests and advice. Medicines must be in the medicine list, so the safety checks still apply. Applying a second template replaces the first.
- **Certificates and referrals after approval.** They can be added by voice or from the More menu without amending the prescription.
- **Consent by voice is more forgiving.** A short yes or no answers it however speech-to-text writes it: "Oh." (how हो is often transcribed), "हो।", or a repeated "हाँ, ठीक है। हाँ, ठीक है।".
- **Indian voice for the spoken lines.** With `SARVAM_API_KEY` set, the consent question and the confirmation lines play in Sarvam Bulbul v3 in the patient's language (`SARVAM_VOICE`, default `shreya`). Each line is cached on disk. Without the key, or on any failure, the browser voice is used.

**For the patient and the shop**

- **Teach-back was removed.** The patient gets the explanation aloud in their language with a picture dose chart.
- **Pharmacy is one question and one WhatsApp message**: see [Pharmacy](#pharmacy), including product links for online pharmacies.

**Demo**

- **Sample visits never become the patient's real visit.** Opening a patient after a sample starts a fresh visit, and clicking a patient stops a sample that is still playing.
- **The tour** runs without the microphone and does not ask the consent question aloud.

## Pharmacy

One question on the clinic screen, a WhatsApp message to the shop, and optional search links for the patient. No extra pages, no prices kept, no cart.

1. **"Medicines from which shop?"** After confirmation the **Hand to the patient** panel asks this. The **patient** names the shop and the clinic types it (known shops autocomplete, A to Z, never ranked). The doctor never chooses a pharmacy. For a shop the clinic doesn't know, it can add the shop's WhatsApp number. **Change** replaces it.
2. **The shop's message.** **Send prescription to <shop>** opens WhatsApp (`wa.me`) to the shop with the medicines **exactly as prescribed**, one line each as on the A4 print: `1. NITROFURANTOIN 100 mg (Niftran) · 1 capsule · 1-0-1 (morning, night) · 5 days · After food`. Brand names stay; nothing is substituted, priced or counted. The patient appears as first name and last initial. With no number on record, WhatsApp opens and asks which chat. A person at the clinic presses Send: there is no automatic sending.
3. **The patient's message** gets one line, in their language: *"Medicines being kept ready at <shop>."* (`READY_AT` in `server/questions.js`).
4. **Buy online (the patient's choice).** The patient's WhatsApp message (the one **WhatsApp** tap) also carries a block each for **Tata 1mg**, **PharmEasy** and **Apollo 24/7**, with a link for every medicine. For each one the app uses, in order: the **product page** from a saved table of common medicines (`demo-data/pharmacy-links.json`: 215 PharmEasy pages for the brands and strengths in `server/drugs.js`, rebuilt with `node scripts/find-pharmacy-links.mjs`); a **live lookup** of PharmEasy's public search page (cached, 2.5 s limit; `PHARMACY_LIVE_LOOKUP=off` turns it off); otherwise the site's **search link**. A product is used only if its name is exactly the prescribed brand and strength (no "Plus", "ER" or other strength), so a near miss becomes a search link, never a wrong product. 1mg and Apollo fill their search pages in the browser, so they always get the search link. No prices or cart are kept here.

The shop's message ends with a link to the prescription PDF (`/print/visit/<id>/rx.pdf`, no login, like the patient's page): `Prescription (PDF): …`.

The three seeded shops (`demo-data/seed.json`) have made-up WhatsApp numbers. The day summary counts prescriptions sent to a shop. Re-ordering a refill is being redesigned: the patient page shows the "running out" alert only, and the old `POST /api/patients/:id/refill-order` stays on the server for that work.

## What is ours and what comes from APIs

| Part | Ours (plain code in this repo) | External API or library |
|---|---|---|
| Speech-to-text | Clip cutting at pauses, silent-clip filter, drug-name keyword list, low-confidence rejection ("Phir se boliye") | OpenAI transcription (`OPENAI_STT_MODEL`, default `gpt-transcribe`); or the browser's Web Speech API (Chrome / Edge, which sends audio to Google) |
| Who said it | Rules on the words (`server/conversation.js`) | Optional OpenAI re-check of the whole conversation (`labelSpeakers`) |
| Understanding | Rules parser for Roman and Devanagari Marathi / Hindi / English, spoken numbers, brands → generics, fuzzy matching that asks (`server/parser.js`, `server/drugs.js`); routing, and validation of every AI answer against what was said (`server/understanding.js`) | OpenAI (`OPENAI_LLM_MODEL`, default `gpt-6-luna`, strict JSON schema), only for lines with a correction word, an unclear name, a missing field or an edit of an earlier medicine |
| Safety | All of it: allergy, child dose by weight, maximum doses, pregnancy, age 65+, interactions, duplicates, danger signs (`server/safety.js`, `server/emergency.js`) | none, ever |
| Patient-facing words | Explanations, answers to questions, WhatsApp messages, print lines: fixed templates (`server/lang.js`, `server/questions.js`) | none |
| Voice for the patient | Cache on disk, number-to-words for Marathi / Hindi | OpenAI text-to-speech (`OPENAI_TTS_MODEL`, default `gpt-4o-mini-tts`); or the browser's `speechSynthesis` |
| Doctor's English gist of a patient question | Intent gist from rules (`questionGist`) | Optional OpenAI translation (`translateForDoctor`), for the doctor only |
| Lab report photo | Range checks; the doctor confirms every value (`server/labphoto.js`) | OpenAI vision (`OPENAI_VISION_MODEL`, default `gpt-6.1-terra`) |
| Sample-visit voices | Playback order and labels (`public/js/line-voice.js`) | Sarvam Bulbul v3, recorded once offline by `scripts/record-sample-voices.mjs` (needs `SARVAM_API_KEY`); no runtime call |
| PDF, QR | Layout (`server/pdf.js`, `server/print.js`, `server/qr.js`) | `pdfkit`, `qrcode-generator`, Noto Sans Devanagari font (OFL) |
| WhatsApp | Message in the patient's language, `wa.me` links | WhatsApp itself: a person presses Send (no Business API) |
| Pharmacy | The shop the patient names, its message with the medicines as prescribed (`server/pharmacy.js`) | WhatsApp itself: a person presses Send |
| FHIR export | FHIR R4 document Bundle of a confirmed visit (`server/fhir.js`) | none (no ABDM integration) |

## Fallback for each provider

The app starts and works end to end with no key. `/api/health` and the header chip show which provider is active (`set` / `not_set`, never values). Daily caps on paid calls (`DAILY_STT_LIMIT`, `DAILY_TTS_LIMIT`, `DAILY_LLM_LIMIT`; 500 / 300 / 1000 by default, `0` for no cap) fall back exactly as with no key until the next day (India time).

| Provider | Without a key, after a failure, or at the daily cap |
|---|---|
| OpenAI speech-to-text | After two failures in a row it switches to browser speech (Chrome / Edge) and retries OpenAI every 20 s in the background, switching back when it works. A bad key, a missing key or the daily cap switches at once, with no background retry. Without browser speech: typing or Wispr Flow. |
| OpenAI understanding | The rules parser result is used if there is no key, the line is clean, **Rules only** is on, the call fails, it takes over 4 s, or the cap is reached. The "heard in" chip says which engine understood the line and why. |
| OpenAI speaker re-check | Labels from the words alone. The check is skipped when there is no key, nothing new was said, or the cap is reached; a stale or failed pass is dropped. |
| OpenAI text-to-speech | The browser voice. With no Marathi voice installed, a Hindi voice reads the Devanagari and the screen says so. Cached clips are reused and don't count against the cap. |
| OpenAI translation for the doctor | The rules gist ("Before or after food?") or the patient's own words. |
| OpenAI vision (lab photo) | "OpenAI key not set": the doctor types the values instead. |
| Sample-visit voices | The pre-recorded Sarvam clip, then OpenAI text-to-speech with a key, then the browser voice. |
| WhatsApp share | `navigator.share` with the PDF attached where the browser supports it, otherwise the `wa.me` link. |
| Pharmacy | The `wa.me` link without a number when the shop has none on record: WhatsApp asks which chat. |

## Safety rules

All plain code in `server/safety.js`, never the LLM. The tier decides whether a flag blocks approval (see above).

| Rule | Tier |
|---|---|
| Allergy by drug or class (penicillin → amoxicillin, co-amoxiclav, ampicillin, cloxacillin; sulfa → cotrimoxazole) | Red; penicillin allergy with a cephalosporin is an amber cross-reaction check |
| Child dose in mg/kg, using the weight said this visit or the latest record from the last 30 days, shown with its source; never a guessed weight | Red above the range, amber below it; yellow "Weight needed" without a weight |
| Above the per-drug single or daily maximum; more often than usual | Red |
| Name not in the medicine list, or unclear / look-alike ("Cefixime ya Cefuroxime?") | Red (the screen offers no override for an unclear name) |
| Same generic twice (Dolo + Crocin) | Red; same class twice: amber |
| Warfarin + metronidazole or ciprofloxacin | Red |
| NSAID with aspirin / clopidogrel / warfarin | Amber; red with warfarin or with two of them |
| Clopidogrel + omeprazole / esomeprazole; atorvastatin + clarithromycin | Amber |
| Age 65+ with an NSAID | Amber |
| Pregnancy (marked on the health card or said by voice): NSAIDs (red in the 3rd trimester, amber before), doxycycline, statins, warfarin, ARB / ACE inhibitors (red); fluoroquinolones (amber); cotrimoxazole (red in the 1st trimester, amber after). **Demo values, needs clinical review.** | Red or amber |
| Unusual strength; already a regular medicine | Amber |
| Missing strength, frequency or duration | Yellow (never filled in by guessing) |

## Accuracy eval

`npm run eval` scores two sets with the rules parser and prints per-language accuracy and **wrong drugs saved**: medicines that ended up in the draft without being meant and without a confirmation flag. That number must be 0, or the command fails.

- **Main set:** 60 sentences ([eval/cases.json](eval/cases.json)) in Marathi (Roman and Devanagari), Hindi / Hinglish and English: self-corrections, brands, syrups, removals, lines with no medicine, unclear names that must be asked. Results: [eval/RESULTS.md](eval/RESULTS.md).
- **Held-out set:** 20 sentences written by someone other than the parser's author ([test/eval/heldout.json](test/eval/heldout.json)). The first run is kept exactly as it came out: [eval/RESULTS-heldout.md](eval/RESULTS-heldout.md).

| Set · engine | Exact | Fields | Wrong drugs saved |
|---|---|---|---|
| Main · rules | 60/60 | 100% | **0** |
| Main · OpenAI understanding (30 Nov) | 60/60 | 100% | **0** |
| Held-out · rules, **first run** | 16/20 | 94% | **1** (saved Cefuroxime from *"Cefixime ya cefuroxime... cefixime 200"*) |
| Held-out · OpenAI, **first run** | 18/20 | 95% | 0 |
| Held-out · rules, after general fixes | 20/20 | 100% | **0** |
| Held-out · OpenAI, after general fixes (30 Nov) | 20/20 | 100% | **0** |

*Caveats:*

- The main set is a regression set, not an independent benchmark.
- After its first run, the held-out set's gaps were fixed with general rules, so its "after" score is no longer on unseen sentences.
- The OpenAI rows are from the last run with a key, on 30 Nov, before the 12 December changes, and an OpenAI run is not deterministic.
- Sentences from real doctors would score lower.
- `test/heldout-fixes.test.js` also covers transcripts from the spoken (synthetic-voice) run, such as "60,000 IU", "six fifty" and "साडे सहाशे".

## Privacy

- **Consent first:** the answer, time, language and who answered are recorded before any patient audio.
- **Audio is not stored:** each clip is held in memory until it is transcribed, then dropped. Speaker labels come from the words, never from a voice print. With a key, transcription goes to OpenAI; without one, Chrome's built-in speech sends audio to Google.
- **Lab report photos are not stored**; only the values the doctor confirms are saved, marked with their source.
- **Local records** in `data/store.json` (or the Docker volume). Every read and write is in Settings → **Access log**. A patient's record can be exported as JSON, and a confirmed visit as a FHIR R4 Bundle (structured for ABHA linking later; no real ABDM integration).
- **The shop gets the prescription, and only when the clinic taps Send:** the message names the patient by first name and last initial and lists the medicines, and it links the prescription PDF (`/print/visit/<id>/rx.pdf`), which has the full name, age, allergies and the rest of the prescription, as a paper prescription would. Like the patient's own page, that link needs no login: anyone who has it can open it. The visit stores the shop's name and number with `namedBy: 'patient'`.
- **The key stays on the server:** it is never sent to the browser and never logged.

## Honest limitations

- **No login.** Anyone with the URL can open the workspace and the demo records. On any address other than localhost the workspace shows a banner saying so, and **Reset demo data** works at most once a minute (`RESET_COOLDOWN_SEC`).
- **WhatsApp is not automatic.** For the patient and for the shop, WhatsApp opens with the message ready for a person to send. The shop message is in English.
- **AI suggestions only cover lines sent to the server as doctor lines.** A patient line flipped to doctor (by a tap or the AI re-check) is re-understood and applied directly, without the suggestion chip, and the **Rules only** switch does not apply to that path.
- **Limited medical content:** 67 medicines in `server/drugs.js` and a short interaction list. Paediatric dosing covers a few drugs, and the limits are prototype flagging values, not prescribing guidance.
- **Marathi phrases need review:** patient-facing Marathi lines are marked for native-speaker review.
- **Without a key, voice needs Chrome or Edge.** Firefox and Safari can still type, use Wispr Flow or play the sample visits.
- **Prototype scope:** single doctor, local JSON store, no encryption at rest, not a medical device.

## Roadmap

1. **Pharmacy:** refill re-ordering to the shop the patient named.
2. **Patient side:** real WhatsApp Business API sending to the patient and the shop (templates, media, receipts, opt-in), reminder calls in the patient's language, and refill dates from dispensing data instead of estimates.
3. **Text-to-speech:** move off `gpt-4o-mini-tts` before it shuts down (6 Jan 2027, per `server/providers/openai-tts.js`).
4. **Production:** login, ABHA linking, India-hosted speech, encryption at rest, multi-doctor clinics, a larger reviewed drug and interaction database.

## Deploy on Railway

Railway builds the `Dockerfile` in this repo; no other config file is needed. The app listens on the `PORT` Railway injects and keeps its data on a volume. Patient links in WhatsApp messages use Railway's domain.

1. **New project:** **New Project → Deploy from GitHub repo**, and pick this repository.
2. **Volume** (patient records, access log, cached voice clips): mount path **`/app/data`**.
3. **Variables:**

   | Variable | Value | |
   |---|---|---|
   | `RAILWAY_RUN_UID` | `0` | **Required with the volume.** Railway volumes are owned by root and this image runs as the `node` user; without it the app stops at start-up with "Cannot write to DATA_DIR". |
   | `OPENAI_API_KEY` | your key | Optional. |
   | `DAILY_STT_LIMIT`, `DAILY_TTS_LIMIT`, `DAILY_LLM_LIMIT` | e.g. `200`, `100`, `400` | Optional: the image already caps at 500 / 300 / 1000 per day. `0` removes a cap. |
   | `OPENAI_STT_MODEL`, `OPENAI_LLM_MODEL`, `OPENAI_LLM_REASONING`, `OPENAI_VISION_MODEL`, `OPENAI_TTS_MODEL`, `OPENAI_TTS_VOICE` | model names | Optional; defaults as in `.env.example`. |
   | `PUBLIC_URL` | e.g. `https://rx.example.in` | Only with a custom domain. By default links use `https://$RAILWAY_PUBLIC_DOMAIN`. |

   Don't set `PORT`, `DATA_DIR` or `TZ`: Railway injects `PORT`, and the image sets `DATA_DIR=/app/data` and `TZ=Asia/Kolkata`.
4. **Domain:** Settings → Networking → **Generate Domain**.
5. **Healthcheck path:** **`/api/health`**.
6. **Deploy.** The logs show the address, the active providers and the daily caps. The app shuts down cleanly on `SIGTERM`.

This was tested locally by running the image as Railway does. It has not been deployed to Railway itself.

## Project layout

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how a line flows through the server, the data model and every route.

```
server/            Express API (index.js: start-up, print / PDF, page routes; visits.js: most /api routes)
  parser.js        rules parser: Roman and Devanagari Marathi / Hindi / English, self-corrections
  drugs.js         medicine list, brands, fuzzy matching, the doctor's own medicines and spellings
  understanding.js routing to OpenAI, validation, fallback to rules, suggest-not-edit (splitAiEdits)
  conversation.js  automatic speaker labels; draft rebuilt from the whole conversation
  safety.js        safety rules and alert tiers
  emergency.js     danger-sign word lists (acute vs on effort)
  pharmacy.js      the shop the patient names and its WhatsApp message; refill choice (kept for later)
  lang.js          patient-facing templates, consent
  providers/       OpenAI speech-to-text, understanding, text-to-speech (cached), vision
public/            browser app (plain ES modules, no build step); index.html, patient.html
demo-data/         seed.json (doctor, patients, templates, 3 demo shops with WhatsApp numbers)
eval/              accuracy eval (run.mjs, score.mjs, cases.json, RESULTS*.md)
test/              node:test suites
```
