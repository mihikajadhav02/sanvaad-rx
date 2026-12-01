# Sanvaad Rx

[![CI](https://github.com/mihikajadhav02/sanvaad-rx/actions/workflows/ci.yml/badge.svg)](https://github.com/mihikajadhav02/sanvaad-rx/actions/workflows/ci.yml)

**Voice-first prescriptions for busy Indian OPDs.** The doctor speaks the consultation in Marathi, Hindi, Hinglish or English. Sanvaad Rx drafts a structured prescription, reads it back, takes corrections by voice, catches safety problems (allergies, child doses, risky combinations) and prints a clean A4 prescription with generic names in capitals. Each patient keeps a one-screen health card for their next visit.

Live demo: https://sanvaad-rx.onrender.com  
Product page: https://sanvaad-rx.onrender.com/about  
Demo video: https://youtu.be/DDIC7P8Ri2Q  
Pitch deck: docs/Sanvaad-Rx-pitch-deck.pdf

Prototype. All patients, numbers and records in this repo are fictional.

## Screenshots

| | |
|---|---|
| ![Ramesh's workspace: Amoxicillin flagged red for his penicillin allergy](docs/screenshots/a-workspace-penicillin-flag.png) **Doctor and patient just talk**: each line is labelled Doctor / Patient from its words (tap to flip), the draft fills itself, and Amoxicillin is red because Ramesh is allergic to penicillin. The patient mentioned Pantoprazole: add it, or note it as a current medicine? | ![A4 prescription: PARACETAMOL 650 mg (Dolo 650), allergy box, Marathi line and dose chart under each medicine, QR code](docs/screenshots/b-prescription-a4.png) **A4 prescription**: generic capitals, allergy box, a Marathi line and a sunrise / sun / moon chart under each medicine, QR code. |
| ![Marathi patient view with the teach-back question](docs/screenshots/c-patient-view-marathi-teachback.png) **Patient view in Marathi**: refill alert and the teach-back question. | ![Health card](docs/screenshots/d-health-card.png) **Health card**: alerts, current medicines with refill estimates, vitals trends, recent visits, pending. |
| ![Hand to patient panel: Print, PDF, WhatsApp, QR code and Explain to patient](docs/screenshots/g-hand-to-patient.png) **Hand to patient**, after confirmation: Print · PDF · WhatsApp · QR, and Explain to patient. | ![Patient page on a phone](docs/screenshots/f-patient-page-phone.png) **The patient's phone** (via the QR code): big text, play buttons, picture dose chart. |
| ![Confirmation card before printing or sending](docs/screenshots/e-confirm-card.png) **Confirmation card** (Approve → short readback + this card): nothing prints or sends until the doctor confirms. | |

## Run it (one command)

```sh
docker compose up --build
```

Open **http://localhost:3000**. You don't need a `.env` file or any keys.

Without Docker (Node 22+):

```sh
npm install && npm start      # http://localhost:3000
npm test                      # 188 tests, no keys needed
npm run eval                  # accuracy eval, main + held-out sets (rules parser); -- --openai adds OpenAI understanding (costs money)
```

To use OpenAI, copy `.env.example` to `.env` and set `OPENAI_API_KEY`. Both `npm start` and `docker compose` pick it up.

**Daily caps on paid OpenAI calls:** `DAILY_STT_LIMIT`, `DAILY_TTS_LIMIT` and `DAILY_LLM_LIMIT` (see `.env.example`). They are **on by default everywhere** (`npm start`, Docker, Railway) at 500 / 300 / 1000 per day; set a smaller number to spend less, or `0` for no cap. When a cap is reached, that feature falls back exactly as with no key (browser speech or typing, browser voice, rules parser) until the next day (India time). Cached voice clips don't count. Today's usage is shown in Settings and `/api/health`.

## Deploy on Railway

Railway builds the `Dockerfile` in this repo; no other config file is needed. The app listens on the `PORT` Railway injects, keeps its data on a volume, and uses Railway's domain for the patient links in WhatsApp messages.

1. **New project:** in Railway, **New Project → Deploy from GitHub repo** and pick this repository. Railway finds the `Dockerfile` and builds it.
2. **Volume (patient records, access log, cached voice clips):** add a volume to the service with mount path **`/app/data`**.
3. **Variables** (service → Variables):

   | Variable | Value | |
   |---|---|---|
   | `RAILWAY_RUN_UID` | `0` | **Required with the volume.** Railway volumes are owned by root and this image runs as the `node` user; without it the app stops at start-up with "Cannot write to DATA_DIR". |
   | `OPENAI_API_KEY` | your key | Optional. Without it the app runs on browser speech, rules and browser voices. |
   | `DAILY_STT_LIMIT`, `DAILY_TTS_LIMIT`, `DAILY_LLM_LIMIT` | e.g. `200`, `100`, `400` | Optional: the image already caps at 500 / 300 / 1000 per day. `0` removes a cap. |
   | `OPENAI_STT_MODEL`, `OPENAI_LLM_MODEL`, `OPENAI_LLM_REASONING`, `OPENAI_VISION_MODEL`, `OPENAI_TTS_MODEL`, `OPENAI_TTS_VOICE` | model names | Optional; defaults as in `.env.example`. |
   | `PUBLIC_URL` | e.g. `https://rx.example.in` | Only with a custom domain. By default links use `https://$RAILWAY_PUBLIC_DOMAIN`. |

   Don't set `PORT`, `DATA_DIR` or `TZ`: Railway injects `PORT`, and the image sets `DATA_DIR=/app/data` and `TZ=Asia/Kolkata`.
4. **Domain:** service → Settings → Networking → **Generate Domain**.
5. **Healthcheck:** service → Settings → Deploy → healthcheck path **`/api/health`**, so a broken build never replaces a working one.
6. **Deploy.** The deploy logs should show three lines like:

   ```
   Sanvaad Rx running at https://<your-app>.up.railway.app (port 8080, data in /app/data)
   Providers: voice=openai understanding=openai tts=openai (OPENAI_API_KEY set)
   Daily caps: STT 500, TTS 300, understanding 1000. TZ=Asia/Kolkata
   ```

   Then open the domain and play a sample visit; `/api/health` shows today's usage against the caps.

Things to know:
- **There is no login.** Anyone with the URL can open the workspace, see the (fictional) demo records and reset them. Use it for demos only, never real patient data. The patient links (`/p/<visitId>`) must stay reachable for WhatsApp and the QR code to work. On any address other than localhost the workspace shows a banner saying so, and **Reset demo data** works at most once a minute (`RESET_COOLDOWN_SEC`, default 60).
- **Volume size:** Railway's free and trial plans give 0.5 GB per volume (Hobby 5 GB). Records are small; cached voice clips are the main growth. Delete `/app/data/tts-cache` if it fills up.
- **Redeploys:** a service with a volume has a few seconds of downtime on each deploy (Railway does not run two copies on one volume). The app shuts down cleanly on `SIGTERM`, and every write is saved as it happens.
- **Microphone:** browsers allow the mic only on https, which Railway's domain provides.

This was tested locally by running the image as Railway does (`PORT=8080`, an empty root-owned volume, `RAILWAY_PUBLIC_DOMAIN` set). It has not been deployed to Railway itself.

## Try it without a microphone

On the start screen, **🧭 Take a 2-minute tour**: small popovers walk you through the queue, a visit (typed, exactly as it would be spoken), the safety flag, the confirmation card, the patient's view, the health card and Aaj ka summary. No key or microphone needed.

1. Click **▶** next to any patient in the queue, or a **▶ sample visit** button on the start screen.
2. The sample visit types that patient's lines as if spoken and runs the real pipeline:
   - consent in the patient's language;
   - the patient's complaint and the doctor's words, with **no Doctor / Patient button**: each line is labelled from what was said, and the draft fills itself;
   - safety checks: a quiet red alert for the doctor only (never spoken in the room), with **Change** and **Override with reason**;
   - a correction by voice;
   - **Approve**: a short readback and the final confirmation card, then Confirm;
   - the A4 print preview and the PDF;
   - the explanation to the patient in Marathi, Hindi or English;
   - teach-back;
   - Priya's own question;
   - the WhatsApp share;
   - for Priya (the last token): "Dawai mangwa do" → pincode by voice → she picks a pharmacy → then **"Aaj ka summary"** for the whole day.
   - Every line is spoken in its speaker's voice, one after another (Dr. Anjali, then the patient), with a small **"AI-generated voice (Sarvam Bulbul)"** label while it plays.

   Sample visits use pre-recorded AI voices; your own speech uses OpenAI if a key is set, or the browser voice otherwise. The clips (50 lines, about 2.5 MB, `public/audio/samples/` + `manifest.json`) are rebuilt with `node scripts/record-sample-voices.mjs` (needs `SARVAM_API_KEY`); the Devanagari each line is spoken from is in `demo-data/sample-speech.json`.

   Sample-visit voices: Sarvam Bulbul v3.
3. Or type your own lines and press Enter: the doctor's and the patient's, in any order. Each line is labelled automatically (tap the label to flip it) and goes through the same pipeline as speech.

[JUDGES.md](JUDGES.md) lists what to click and sentences to try in Marathi, Hindi and English.

## Features

- **Seamless consultation (automatic speakers, the default):** open a patient → spoken consent → the doctor and patient just talk → the draft fills itself → the doctor glances and fixes anything by tap, dropdown, typing or voice → **Approve** → short readback + confirm card → **Hand to patient** (Print · PDF · WhatsApp · QR · **Explain to patient**) → "Agla patient".
  - After consent the microphone stays on for the whole consultation. The mic shows one state: **Listening / Paused / Processing**, with the level meter.
  - **Who said it:** each line (a stretch of speech up to a natural pause) is labelled doctor or patient from its words, with no key: orders, doses, vitals, history questions and app commands → doctor; first-person symptoms, answers ("haan, …", "nahi, …"), "doctor sahab", questions about a medicine → patient. Unclear lines say **check speaker**. Every label is a one-tap flip, and flipping re-works the draft.
  - **With a key**, after every pause one AI call re-reads the whole conversation so far (numbered lines plus the patient's health card) and re-checks every label; a line it relabels is marked "(AI)". Results are cached by content, so nothing is sent when there is no new speech, and an older pass that finishes after a newer one starts is dropped. Medicines still go through the validated line-by-line understanding (eval: 0 wrong drugs). OpenAI's speaker-separating transcription model (`gpt-4o-transcribe-diarize`) was checked and not used: it takes no drug-name prompt or keywords, its speaker letters don't carry across clips, and it shuts down on 26 Feb 2027.
  - **The draft is rebuilt from the whole conversation** after every line: each line's effect is kept, replayed in order (corrections applied, last value wins), then the doctor's hand edits are replayed last. So **an automatic update never overwrites a field the doctor edited by hand**; it is marked **edited by doctor**. What changed is highlighted for a moment, in place (no jump, no flicker).
  - **A patient line never adds a medicine.** A medicine the patient mentions ("main Pantoprazole le raha hoon") asks the doctor: **Add to prescription** or **Current medicine** (noted in findings). What the patient denies ("nahi, ulti nahi", "no fever") never becomes a complaint.
  - **Safety on every update:** drug-list validation and the safety rules run on every rebuild; a new safety problem is a quiet on-screen alert (with a soft chime) shown once per visit, never spoken in front of the patient. The conversation is not read back line by line.
  - **Patients say "theek hai" and "haan" all the time,** so with automatic speakers those never act: approve with the button (or "prescription theek hai"), and the confirm card needs a tap or "confirm". Other voice commands ("nahi, do baar", "undo karo", templates, documents) still work, and are optional.
  - No key: labels by content and drafts by the rules parser, exactly as above. Settings → **Automatic speakers (beta)** off brings back the Doctor / Patient toggle with a readback after every line.
- **Silent test runs:** open the app with `?mute=1` (e.g. `/?mute=1&demoSpeed=4`) and every readback and patient voice still runs, with the same timing and events (TTS is still generated or served from the cache), but nothing plays through the speakers. The patient view inherits it. Automated headless runs use it plus Chrome's `--mute-audio`.
- **Decluttered workspace:** one primary button under the draft, **Approve**. Template, Continue regular meds, Undo, Lab report, Documents, Read back, Print and Patient view are in **More ▾**. After confirmation one **Hand to patient** panel: Print · PDF · WhatsApp · QR, and a big **Explain to patient** button that opens the patient view and plays the explanation.
- **Voice capture:**
  - **OpenAI** (with a key, any browser including Firefox): short clips cut when you pause (~0.55 s), transcribed with a prompt and keyword list of Indian drug and brand names and Hinglish/Marathi dosing words.
  - **Browser speech** (Chrome/Edge, no key).
  - **Typing or Wispr Flow** everywhere.
  - Hold the mic (or Space) for push-to-talk.
  - **Barge-in:** if the doctor starts talking during a readback, it stops at once and listens. The threshold adapts to the app's own voice leaking into the mic. It can be turned off in Settings.
  - **Low-confidence lines are not used:** empty lines, typical speech-to-text noise ("Thank you."), low browser confidence, repeated words, or a doctor line with nothing recognisable get *"Phir se boliye"*, and the draft is left unchanged. Typed lines are never rejected.
  - **The patient's language** is detected from their first answer (consent or complaint; "हो" is Marathi, "हाँ" Hindi). *"Marathi / Hindi / English mein bolo"* overrides it for the visit, and explanations and teach-back follow it.
  - **My vocabulary** (Settings): the doctor's own spellings or brand names, each mapped to a medicine in the list, so safety checks still apply. They are fed into the transcription keywords, the drug matcher and the OpenAI prompt.
  - **Microphone quality:** the mic is opened with echo cancellation, noise suppression and automatic gain. A clip that is mostly silence (a cough, a click, room noise: under 250 ms of voice, or under 20% of the span) is not sent, so it costs no transcription and never says "Phir se boliye" for nothing. From the level meter, each utterance can show **"Too quiet: move closer"** or **"Too loud: move back a little"**.
- **Understanding with OpenAI** (with a key): a doctor line that mentions medicines goes to GPT (`gpt-6-luna`, reasoning `none`, strict JSON schema) together with the current draft. GPT returns only the medicines that line adds, changes or removes, with corrections applied and the last value winning: "Paracetamol, 650? नहीं, actually 500." gives PARACETAMOL 500 mg.
  - The result is validated: names must match the drug list (otherwise flagged to confirm), any number must actually have been said (an invented strength or duration becomes "please confirm"), and a brand is kept only if it was spoken.
  - The same safety rules then run on the result.
  - **Only lines that need it go to GPT.** A clean line (every name matched without doubt, strength, frequency and duration said, no correction word, and every number explained) uses the rules result at once, with no network round trip, so it stays under 2 s. A line goes to GPT when it has a correction word (nahi, नहीं, नाही, no, actually, sorry, I mean…), an unclear or unmatched name, a missing field, a number the rules could not place, or an edit of an earlier medicine.
  - Vitals, tests, templates, documents and commands always use the rules parser.
  - Falls back to the rules parser if there's no key, the call fails, or it takes over 4 s.
  - The header chip shows "Understanding: OpenAI". The "heard in" chip shows which engine understood each line and why (for example "rules · clean line" or "OpenAI · correction word"), and its hover breakdown shows how long the model took.
  - A warm-up call at start-up avoids the slow first request.
- **Understanding by rules** (always on; the no-key path and the fallback): a rule-based parser for Roman and Devanagari Hinglish/Marathi/English:
  - spoken numbers ("saade chhe sau", "पाचशे");
  - frequencies ("teen vela", "subah-shaam", "रात्री");
  - durations, food timing, vitals and tests;
  - brand → generic, keeping the brand ("Dolo 650" → PARACETAMOL 650 mg (Dolo 650));
  - about 60 OPD generics, with fuzzy matching that asks "Cefixime ya Cefuroxime?" instead of guessing.
- **Versions after confirmation:** **✎ Amend prescription** asks for a reason and opens version 2 (then 3…). The doctor changes it by voice or tap and confirms it on the card as usual; until then the patient's page, print, PDF, answers and WhatsApp keep the last confirmed version. The new version is marked **"Updated (version 2)"** on the patient page and printed as *"Version 2 · updated …"*; the health record is updated in place (courses the new version dropped are removed). Every change (time, what changed, voice or typed / manual, amendments with their reason) is in **Settings → Access log**.
- **"Undo karo"** (or the ↶ Undo button): undoes the last change to the draft, voice or manual, one step at a time, and reads back what was undone (*"Undo: Amoxicillin hataya."*). The undone line is struck through in the transcript; safety re-runs. Not after confirmation.
- **Voice corrections:** "Nahi, do baar", "Paracetamol hatao", "Amoxicillin hatao, Azithromycin 500 roz ek baar teen din", "650 nahi 500", "Follow-up 5 tarikh", "Phir se bolo" (and, with the Doctor / Patient toggle, "Ye patient ne kaha tha").
  - Self-corrections inside a sentence ("650… nahi, 500", "Amoxicillin… nahi, Azithromycin") keep only the final value, and the readback says only that.
- **Manual editing (tap), same draft as voice:**
  - Tap a medicine row to edit it. The name has autocomplete from the drug list, covering generics and brands ("Dolo (Paracetamol)").
  - Dropdowns: strength (the drug's usual strengths plus syrups and "Other…"), dose, when (1-0-0 … 1-1-1-1, SOS, Weekly), days (1, 3, 5, 7, 10, 14, 1 month, 3 months, Other…) and food (Before / After / Any). Brand is optional and editable.
  - "+ Add medicine" at the bottom, and ✕ per row.
  - Vitals, findings, diagnosis, tests, advice and follow-up (with a date picker) are click-to-edit.
  - Every edit is saved at once, the safety rules re-run instantly, the new readback line is shown with ▶, and the edit is logged in the transcript.
  - Voice corrections then apply to the medicine you just edited.
- **Readback:** short Hinglish confirmation of each line. When food timing is missing, the full readback asks *"Khaane se pehle ya baad?"* and accepts a short spoken answer ("pehle", "baad", "jevnanantar", "after"). "Prescription banao" reads every medicine, pausing after each so you can correct it.
- **Templates and repeats:**
  - "Acidity wala template lagao", "UTI template", "Viral fever template".
  - "Pichli dawai continue karo, teen mahine" repeats the regular medicines.
- **Consent:**
  - Asked aloud in the patient's language, or of the parent for a child.
  - A "no" switches to doctor-only dictation.
- **Final confirmation, before anything is printed, downloaded or sent:**
  - **Approve** (or "Print karo", "Bhejo", "PDF"; with the toggle also "Theek hai") opens a confirmation card. It shows the patient, allergies, each medicine (generic and brand, strength, frequency, days, food), tests, advice, follow-up and any overridden flags.
  - A one-line summary is read aloud: "2 medicines, follow-up 5 December. Confirm?"
  - Confirm (or "haan" with the Doctor / Patient toggle; "confirm" with automatic speakers) approves it.
  - "Nahi" goes back to the draft. Any other line counts as an edit: the card closes and the line is applied to the draft.
  - Red and unconfirmed items block confirmation.
  - The server refuses to print, make a PDF or share an unconfirmed visit.
- **After confirmation, three actions, each also by voice:**
  - **Print** ("print karo"): the A4 print view.
  - **Download PDF** ("PDF download karo"): a real A4 PDF made on the server with pdfkit, named like `Ramesh-Patil-2026-11-29.pdf`.
  - **Send on WhatsApp** ("WhatsApp bhejo"): a short message in the patient's language with the doctor, date, each medicine and when to take it, the follow-up, and a link to the patient's own page `/p/<visitId>`. On that page they can read the prescription, play the voice note and download the PDF. Family members who get messages get their own links. Where the browser supports `navigator.share` with files (phones, Safari, Chrome), the PDF is attached directly; otherwise it opens the `wa.me` link.
  - **QR code for the patient's phone:** the confirmed card shows a QR code to `/p/<visitId>` (the same link as WhatsApp: `PUBLIC_URL`, the Railway domain, or the address you opened the app at). It is also printed bottom-left on the A4 prescription and the PDF, with a caption in the patient's language. The patient page is built for phones: big text and thumb-sized play buttons.
  - "Agla patient" opens the next token once the visit is confirmed. If it isn't, the card opens first.
  - On confirmation the health card updates automatically: visit, vitals, course medicines with end dates, follow-up, tests.
- **Patient explanation:** after approval, **🧑 Patient view** (also at `/p/<visitId>`) explains each medicine in the patient's language.
  - Built from fixed, reviewed templates, never free LLM text, e.g. *"पॅरासिटामॉल, जी डोलो नावाने मिळते: सकाळी, दुपारी आणि रात्री एक-एक गोळी, जेवणानंतर, पाच दिवस."*
  - A morning / afternoon / night dose chart (🌅 ☀️ 🌙) and Devanagari medicine names.
  - With a key it is spoken by OpenAI text-to-speech (`gpt-4o-mini-tts`, voice `marin`, labelled as AI-generated) and cached on disk, so the same line is never paid for twice.
  - Without a key, or if OpenAI fails, the browser voice is used. With no Marathi voice, a Hindi voice reads the text and the screen says so.
  - **Autoplay-safe:**
    - The first tap unlocks one shared audio player, and the embedded patient view plays through the workspace's player, so sample visits are audible in Firefox too.
    - If a browser still blocks sound, a big **▶ Play explanation** button appears with "Your browser blocked sound: tap to play".
    - The patient view shows "Generating voice…" while the audio is made, and a clear message if it fails.
    - ▶ buttons sit next to the explanation, every medicine line and the doctor's readback (▶ Replay), so anything can be replayed.
- **Teach-back:** one question about the most important medicine (an antibiotic first), e.g. *"अझिथ्रोमायसिन: ही गोळी दिवसातून किती वेळा घ्यायची?"*
  - Answer by voice or by tapping, in numbers or words in any of the three languages ("एकदा", "teen vela", "twice").
  - ✓ understood, or ✗ with the explanation repeated once and the question asked again. The result is saved on the visit.
- **WhatsApp from the patient view:**
  - `wa.me` links for the patient and each family member who gets messages (Ramesh's son, Aarav's mother).
  - With a key, an MP3 voice note to download.
  - **Real WhatsApp Business API sending is out of scope:** the app only prepares the message and opens WhatsApp (or the share sheet), and a person presses Send. See the roadmap.
- **The patient's own question, and the doctor's answer** (a loop, always in the patient's language):
  - Asked on the patient page (voice or typing) or said during the visit, e.g. *"Ye goli khaane se pehle leni hai ya baad mein?"* → *"Nitrofurantoin khaane ke baad leni hai."* Questions the approved prescription answers are answered at once, from fixed templates, in the language they were asked in (Roman-script Marathi gets a Marathi answer, never Hindi).
  - **Anything else goes to the doctor:** during the visit it appears straight away above the draft with an English gist (with a key, a short GPT translation for the doctor only), and after the visit in **📨 Questions** with a count badge.
  - **The doctor answers** by typing, a 🎤, Haan / Nahi, or by saying *"Jawab: khaane ke baad"*. If the answer fills a field of an existing medicine (e.g. food), the draft updates and safety re-runs; an answer can never add or remove a medicine, and an approved prescription is never edited from an answer.
  - **The patient gets the answer in their language:** the prescription's own answer when a field changed, a fixed "yes" / "no" sentence, or *"डॉक्टर म्हणतात: …"* with the doctor's own words (never machine-translated). During the visit it is spoken aloud; on the patient page it appears under **Your questions** with ▶ and **Send on WhatsApp**.
  - Unanswered questions stay in the health card's **Pending** box and are listed in **Aaj ka summary**.
- **Emergency danger signs** (fixed word lists in Marathi, Hindi and English, checked before any AI; `server/emergency.js`): chest pain, breathlessness, fainting, severe bleeding, stroke signs, seizure, in what the patient says or asks ("seene mein dard", "धाप लागते", "she fainted"…; "seene mein dard *nahi* hai" is not flagged).
  - The doctor sees a red **DANGER SIGN** banner, with a soft chime (not spoken); an urgent question is marked red in **📨 Questions**.
  - The patient's page shows *"Call 108 now or go to the nearest hospital"* in their language with a 📞 108 button, and a question containing a danger sign gets that message first, never an answer from the prescription.
  - It never gives medical advice and is not a diagnosis: it is a word list that errs on the side of telling the doctor.
- **Lab report photo** (📷 Lab report; with a key): upload a photo, or capture one on a phone.
  - OpenAI (`gpt-6.1-terra`, image input, strict JSON) reads BP, fasting / PP / random sugar, HbA1c, TSH and lipids.
  - Values are range-checked and shown marked **"from report photo, check values"** with what was printed. The doctor unticks or edits anything wrong, and only confirmed values go into today's vitals (marked with their source). HbA1c and LDL get trend lines on the health card.
  - The photo is never stored. Without a key the button says "OpenAI key not set".
  - Tested on a synthetic report: all 8 values read correctly in about 5 s.
- **Print:** A4, black and white:
  - letterhead with the registration number (doctor, qualifications, registration number, clinic name, address, phone and timings are editable in **Settings → Clinic and doctor** and appear on every printout and PDF; the demo doctor is the default);
  - allergies in bold;
  - `GENERIC CAPITALS strength (Brand)`;
  - **under each medicine, one line in the patient's language** (Devanagari for Marathi and Hindi), e.g. *"सकाळी आणि रात्री एक गोळी, जेवणानंतर, ५ दिवस"*, from fixed templates, never AI;
  - **a picture dose chart** for patients who can't read: sunrise / high sun / moon, solid black when a dose is due, faint grey when not;
  - the **QR code** to the patient's page, with a caption in their language;
  - signature line and the generics footer.
  - The PDF embeds **Noto Sans Devanagari** (SIL Open Font License, `server/fonts/OFL.txt`) so Marathi and Hindi print as real Devanagari, not transliteration.
  - **Medical certificate** by voice ("Do din ka medical certificate banao").
  - **Referral letter** by voice ("Orthopaedic ko referral letter banao" / "ऑर्थोपेडिकला रेफरल लेटर बनवा"). It is prefilled with complaints, findings, known conditions, allergies, regular medicines and today's medicines.
  - **Lab order** from the tests ("CBC aur sugar test likho", or a template's tests), with a fasting note where needed.
- **Pharmacy (demo):** in the patient view the patient says *"Dawai mangwa do"*.
  - The app asks for the pincode by voice (digits or words, e.g. "char ek ek shunya teen aath").
  - It lists the demo pharmacies with distance, delivery and ETA.
  - The patient picks by number or name ("doosra", "Jan Aushadhi"), then sees "Order sent (demo)".
  - The doctor never chooses the pharmacy and never sees any fee. Only the medicine list (with quantities) would go to the chosen pharmacy; nothing is actually sent.
- **After the visit (patient page):**
  - **Refill alerts** for regular medicines: "Metformin runs out in 12 days" on the patient page and the health card.
    - The run-out date is known when a visit continued the medicine for a set period. Otherwise it's estimated as 30 days from the last visit that prescribed or continued that medicine (a visit about something else doesn't refill it), because the demo records have no dispensing dates, and it's labelled "estimated".
    - The patient taps Reorder or says *"haan" / "हो"*, which goes to the pharmacy demo with a 30-day quantity.
  - **Reminder schedule** by morning / afternoon / night for every active medicine (today's and regular ones), with **▶ Play today's reminder** spoken in their language from fixed templates.
  - **Tracking:** plays of the explanation, medicine lines, reminders and voice-note downloads are counted. When a patient is seen within 2 days of a due follow-up, it counts as "returned on time".
- **"Aaj ka summary"** (voice or the 📊 button), shown and spoken:
  - **Time saved (estimate):** compares each visit's Rx timer (patient opened → confirmed) with an assumed 2 minutes for a handwritten prescription (`HANDWRITTEN_RX_SECONDS`); a slower visit counts as zero. Labelled *estimate* on screen and in speech, with the assumption stated.
  - **Questions waiting for your answer** are listed by patient.
  - patients seen, average and fastest prescription time;
  - allergies caught and safety warnings (counted from every flag raised during each visit);
  - certificates, referrals and lab orders;
  - the teach-back pass rate, patient questions and pharmacy orders;
  - **voice notes played** (patients and plays) and **follow-ups returned on time**;
  - overdue and due-this-week follow-ups and tests (e.g. Ramesh's HbA1c, Kamala's lipid profile).
- **New patient:** say *"Naya patient, Sneha Pawar, 31 saal"*, or tap **+ New patient** for a short form (name, age, sex, language, phone, allergies). Allergies entered there drive the safety checks from the first line.
- **When things go wrong:** if the server can't be reached, the workspace says so and keeps the typed line so Enter retries it. A wrong or expired patient link explains itself in Marathi, Hindi and English. Print links for an unconfirmed or missing visit show a plain explanation instead of a blank page.
- **Health card:** alerts, current medicines, vitals sparklines (improving / worsening / stable), recent visits, pending items (including the patient's voice replies since the last visit), background. "Ramesh ka summary" reads it aloud.
- **Accessibility:** every action works from the keyboard (medicine rows and the click-to-edit boxes are buttons: Enter / Space edits), icon-only buttons have labels, focus is always visible, every safety flag starts with a word (**⛔ Must fix**, **⚠ Check**, **✎ Fill in**) so colour is never the only signal, and the patient page has an **A+** large-text toggle remembered on the phone.
- **Installable (PWA):** the workspace installs on a tablet and the patient page on a phone ("Add to Home screen"; the patient's icon opens their own page). The service worker caches the app shell only, network first, and never patient data (`/api`, `/print`); there is no offline mode beyond that.
- **Timer and latency:**
  - The Rx timer runs from opening the patient to approval.
  - "heard in 1.2 s" shows the time from when the doctor stops speaking to the start of the readback, and is logged on the server.

## Accuracy eval

`npm run eval` scores two sets with the rules parser (no key); CI runs it, with `npm test`, on every push. It prints the per-language accuracy and **wrong drugs saved**: medicines that ended up in the draft without being meant and without a confirmation flag. That number must be 0, and the command fails otherwise. `npm run eval -- --openai` also scores OpenAI understanding with your key (it costs money; run it rarely).

- **Main set:** 60 sentences ([eval/cases.json](eval/cases.json)) written while building the parser: Marathi in Roman and Devanagari, Hindi / Hinglish, English; self-corrections, brands, syrups, removals, lines with no medicine, unclear names that must be asked. Results: [eval/RESULTS.md](eval/RESULTS.md).
- **Held-out set:** 20 sentences written by someone else ([test/eval/heldout.json](test/eval/heldout.json)). The first run was saved exactly as it came out, before any code change: [eval/RESULTS-heldout.md](eval/RESULTS-heldout.md).

| Set · engine | Exact | Fields | Wrong drugs saved |
|---|---|---|---|
| Main · rules | 60/60 | 100% | **0** |
| Main · OpenAI understanding | 60/60 | 100% | **0** |
| Held-out · rules, **first run** | 16/20 | 94% | **1** (saved Cefuroxime from *"Cefixime ya cefuroxime... cefixime 200"*) |
| Held-out · OpenAI, **first run** | 18/20 | 95% | 0 |
| Held-out · rules, after general fixes | 20/20 | 100% | **0** |
| Held-out · OpenAI, after general fixes | 20/20 | 100% | **0** |

**The voice path, end to end.** Each of the 80 sentences was spoken by OpenAI's voice, transcribed, and run through the whole pipeline. That exposed dangerous gaps no typed sentence had: *"60,000 IU"* read as 60 IU, *"six fifty"* as 6 mg, *"साडे सहाशे"* as 600.5 mg, and *"सेफोक्सीम"* (a mishearing) saved as Cefixime without asking. All are fixed and covered by tests that use the actual transcripts. Look-alike / sound-alike drugs (Cefixime / Cefuroxime, the -floxacins, the -prazoles, …) now always ask on an inexact match. Transcription itself still mishears some names and numbers, which is why every line is read back and unclear names are asked, never guessed.

*Honest caveats:*
- The main set is a **regression set, not an independent benchmark**. After its first run, the held-out set's gaps were fixed with general rules (night / SOS words, ORS and packets, "X ya Y" alternatives), so its "after" score is no longer on unseen sentences. Sentences from real doctors would score lower; please add yours.
- The voice-path test used synthetic speech, which is cleaner than a busy OPD.
- Earlier bugs found by the eval, all fixed: "Remove the paracetamol" didn't remove it; "Losix 40" was silently matched to Furosemide (Latin-script near-misses now need ≥ 0.9 similarity or they're asked); GPT once substituted Furosemide for "Losix" on its own (every medicine GPT returns must be anchored in the words actually said).
- The OpenAI run is not deterministic.

## Safety rules (plain code in `server/safety.js`, never the LLM)

| Rule | Result |
|---|---|
| Allergy by drug or class (penicillin → amoxicillin, co-amoxiclav, ampicillin, cloxacillin; sulfa → cotrimoxazole) | **Red**, approval blocked until removed or overridden with a reason |
| Child under 12: mg/kg per dose (paracetamol 10–15, ibuprofen 5–10…) | **Red** with the safe range ("22 kg → 220–330 mg per dose"). The weight is the one said this visit, else the latest in the record from the last 30 days, shown with its source ("22 kg (from record, 30 Nov)"); otherwise a quiet **"Weight needed"** prompt. Never a guessed weight |
| Age 65+ with ibuprofen, diclofenac, aceclofenac, mefenamic acid | Amber alert, blocks approval until changed or overridden |
| Aspirin / clopidogrel / warfarin + NSAID; warfarin + metronidazole or ciprofloxacin; clopidogrel + omeprazole; atorvastatin + clarithromycin | Amber or red alert with the reason; blocks approval until changed or overridden |
| Same generic twice (Dolo + Crocin) | **Red**; same class twice: amber |
| Above per-drug single or daily maximum | **Red** |
| Missing strength, frequency or duration | Yellow "please confirm" (never filled in by guessing) |
| **Pregnancy** (marked on the health card, or by voice: "patient pregnant hai", "garbhavati aahe, saat mahine"): NSAIDs (red in the 3rd trimester, amber before), doxycycline, statins, warfarin, ARB / ACE inhibitors (red); fluoroquinolones, cotrimoxazole (amber; red in T1). **Demo values, needs clinical review.** | Red or amber, with the reason |
| Ambiguous drug name | **Red** with the question ("Cefixime ya Cefuroxime?") |

**Safety alerts are never spoken in front of the patient.** Each one is a quiet red alert by the medicine (and a pop-up above the draft) for the doctor only: what is wrong, where the data came from (*patient record: allergies*, *weight 22 kg (from record, 30 Nov)*, *pregnancy said this visit*, *this prescription*), and **Change** / **Override with reason** buttons, with a soft chime and no words. Every alert blocks Approve until it is fixed or overridden. Settings → **Read safety alerts aloud** turns speech on (off by default). Danger signs are a red banner for the doctor; the patient's own page still tells them to call 108. *Drafting aid only. The doctor checks and signs every prescription.*

## Privacy

- **Consent first:** spoken consent is recorded (answer, time, language, who answered) before any patient audio.
- **Audio is deleted right after processing; only the transcript is kept:**
  - With automatic speakers the whole consultation is listened to after consent, but each stretch of speech is held in memory only until it is transcribed, then discarded. It is never written to disk.
  - Speaker labels come from the words in the transcript, never from a voice print.
  - With a key, transcription goes to OpenAI; without one, Chrome's built-in speech sends audio to Google.
  - A production deployment would use an India-hosted provider under a signed data-processing agreement.
- **Lab report photos are never stored:** they are processed in memory for one request. Only the values the doctor confirms are saved, marked with their source.
- **Local records:** they stay in the local store (`data/`, or a Docker volume). Every read and write is shown in **Settings → Access log**.
- **Export:** a patient's record can be exported as JSON.
- **ABDM-ready export:** **⬇ Export visit (FHIR)** (under the health card, or Settings) downloads a FHIR R4 *document* Bundle of the confirmed visit: Composition (OP consultation note), Patient, Practitioner (registration number), Organization, Encounter, Condition (complaints, diagnosis), MedicationRequest (structured dosage: times a day, duration, as needed, food) and Observation (vitals with LOINC codes). It is **structured for ABHA linking later; there is no real ABDM integration** (no consent manager, no health-information exchange). An ABHA identifier is included only when a real 14-digit ABHA number is on record; the demo patients hold only a link status, and no number is ever invented.
- **No hidden sharing:** no data is sold or shared.
- **The key stays on the server:** it is never sent to the browser and never logged; OpenAI error messages are redacted.

## Honest limitations

- **Demo integrations only:**
  - The pharmacy order and WhatsApp sending are demos: nothing is transmitted to a pharmacy, and WhatsApp opens with the message ready for a person to send.
  - Real WhatsApp Business API sending is out of scope.
- **Latency with a key:**
  - Clean medicine lines (all fields said, names matched, no correction word) use the rules result at once: measured about 1.0–1.3 s transcription + 0.02 s understanding, plus 0.55 s pause detection, so "heard in" is about **1.6–1.9 s**.
  - Lines with a correction word, an unclear or unmatched name, a missing strength, frequency or duration, or an edit of an earlier medicine go to GPT: about 1.2–1.6 s more, so **2.4–3 s** for those lines. In the eval, 38 of 53 medicine lines were clean.
  - The "heard in" chip shows which engine handled each line and why; Settings shows the median for each.
  - The doctor's readback uses the browser voice to keep latency low; only patient-facing speech uses OpenAI.
- **Voices:**
  - Without a key, quality depends on the browser's installed voices, and many systems have no Marathi voice.
  - With a key, `gpt-4o-mini-tts` is used, with instructions to be *"warm, calm and unhurried, like a friendly clinic assistant in India… slowly and clearly for an elderly patient"* and natural Marathi / Hindi pronunciation. Marathi and Hindi are sent in Devanagari with numbers as words (650 → *"सहाशे पन्नास"*) and short comma-separated phrases; the screen text is unchanged.
  - **Settings → Patient voice:** pick a voice per language and ▶ Preview it. Each preview is generated once and cached; changing the voice or the instructions makes new audio, never reusing the old clips. Default: `marin` (OpenAI's recommended voice; the Marathi and Hindi templates speak in the feminine first person, so a female voice fits).
  - OpenAI has announced `gpt-4o-mini-tts` will shut down on 6 Jan 2027; the suggested replacement uses its Realtime API instead.
- **Pause detection** is an energy threshold, tested with synthetic levels and recorded clips but not across many real microphones or noisy OPDs.
- **Without a key, voice needs Chrome or Edge.** Firefox and Safari can still type, use Wispr Flow or the sample visits.
- **Limited medical content:** the drug list has about 60 generics and the interaction list is short. Paediatric dosing covers only a few drugs, and the limits are prototype flagging values, not prescribing guidance.
- **Marathi phrases need review.** Patient-facing Marathi lines are marked for native-speaker review.
- **Prototype scope:**
  - single doctor;
  - local JSON store;
  - no login or encryption at rest;
  - not a medical device.

## Roadmap

1. **Reminders by phone:** real reminder phone calls and IVR in the patient's language (today the reminder is played on the patient page only), plus refill dates from pharmacy dispensing data instead of estimates.
2. **Patient side:**
   - Real sending through the **WhatsApp Business API**: approved message templates, the PDF and voice note as media, delivery and read receipts, and patient opt-in and opt-out. Out of scope for this prototype.
   - Move text-to-speech to the Realtime API before `gpt-4o-mini-tts` shuts down.
3. **Pharmacy:** real integrations (Jan Aushadhi and local chemists) with stock checks, patient-side payment, and a delivery status sent back to the patient.
4. **Faster corrections:** stream GPT's output so lines with corrections also come back under 2 s.
5. **Production:** ABHA linking, India-hosted speech, encryption at rest, multi-doctor clinics, a larger reviewed drug and interaction database.

## Project layout

```
server/            Express API (index.js: routes, print / PDF, error pages, start-up checks)
  config.js        settings from the environment (keys, models, PORT, DATA_DIR, PUBLIC_URL)
  parser.js        Hinglish / Marathi / Devanagari parser, self-corrections
  drugs.js         drug list, brands, fuzzy matching, the doctor's own vocabulary
  safety.js        safety rules (allergy, child dose, elderly, interactions, pregnancy, ...)
  draft.js         applying parsed actions and voice / tap edits to a draft
  understanding.js OpenAI understanding for medicines: routing, validation, fallback to rules
  visits.js        visit sessions, consent, readback, confirmation, patient view API, caps
  readback.js      spoken readback of each line and the full prescription
  record.js        writes an approved visit into the health record
  healthcard.js    the six-box health card
  aftercare.js     refill alerts, reminder schedule, follow-up attendance
  day.js           "Aaj ka summary"
  pharmacy.js      pharmacy demo (pincode, choice, order)
  questions.js     patient questions answered from the prescription; WhatsApp message
  labphoto.js      checks values read from a lab report photo
  lang.js          patient-facing templates (mr / hi / en), consent, teach-back
  print.js, pdf.js A4 prescription, certificate, referral letter, lab order; PDF (pdfkit)
  usage.js         daily caps on paid OpenAI calls
  store.js         JSON store with atomic writes, access log
  demo.js, text.js sample-visit scripts; text normalisation and spoken numbers
  providers/       OpenAI speech-to-text, understanding, text-to-speech (cached) and vision
public/            browser app (plain ES modules, no build step)
demo-data/         seed.json (doctor, 6 patients, templates, pharmacies), DEMO_PATIENTS.md
eval/              accuracy eval: cases.json, run.mjs, RESULTS.md
test/              node:test suites (parser, safety, corrections, seed scenarios, visits, VAD,
                   understanding, aftercare, lab photo, deployment settings)
Dockerfile, docker-compose.yml   one image for local Docker and Railway
```
