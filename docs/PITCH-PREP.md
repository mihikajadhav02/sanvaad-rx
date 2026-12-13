# Finale prep: demo script and Q&A (13 December)

## Submit (Google form, 1:30–2:30 PM)

1. GitHub: https://github.com/mihikajadhav02/sanvaad-rx
2. PPT: `docs/Sanvaad-Rx-pitch-deck.pptx` (11 slides, one section per jury criterion, speaker notes on every slide)
3. Live app (optional): https://sanvaad-rx.onrender.com. Open it once first: a free Render instance sleeps and takes ~50 s to wake.

## Before your slot (10 minutes)

- Run locally on the laptop (`npm start`), not on Render: no cold start, no hall Wi-Fi.
- Chrome, not Firefox. Set `OPENAI_API_KEY` in `.env` if you have it (better speech in a noisy hall); the app works without it.
- **Settings → Reset demo data** so the queue and the tour start clean.
- Test the mic once in the hall. If it's too noisy: type the same lines, or press ▶ on the patient (the sample visit). Say so out loud: "same pipeline, typed instead of spoken".
- Volume up (the patient explanation is spoken in Marathi). Zoom the browser to 110–125% so the mentor can read.
- Have a second tab open on the patient page `/p/<visitId>` on your phone (scan the QR).

## Round 1: 4 minutes (2–3 min demo, then Q&A)

The rule is "complete the core task live, then show your strongest feature". Don't present slides here.

| Time | Do | Say |
|---|---|---|
| 0:00 | Open **Ramesh Patil** (58, Marathi, penicillin allergy). | "A GP in Pune, 40 patients a day, 2 minutes each. Watch one visit." |
| 0:10 | Consent: tap **Yes** (or he says "हो"). | "Consent first, in his language. No audio is stored." |
| 0:20 | Speak: *"Don divas zale taap aahe, khokla yeto"* (patient), then *"Paracetamol 650 din mein teen baar paanch din khaane ke baad"*, then *"Amoxicillin 500 teen baar paanch din"* | "No buttons: each line is labelled doctor or patient from its words, and the draft fills itself." |
| 0:50 | The red alert appears on Amoxicillin. | "He's allergic to penicillin. That check is plain code, never the AI, and it's only on the doctor's screen, not read out in front of the patient." |
| 1:05 | Speak: *"Amoxicillin nahi, Azithromycin 500 roz ek baar teen din"* | "Corrections the way doctors actually talk." |
| 1:20 | **Approve → Confirm.** Open the A4 / PDF. | "Nothing prints or goes on WhatsApp until the doctor confirms. Generic in capitals, brand in brackets, a Marathi line under each medicine." |
| 1:45 | **Explain to patient** (Marathi audio + dose chart), then the teach-back question. | "This is the half other scribes leave out: he hears it in Marathi and we check he understood." |
| 2:20 | Show the QR → patient page on your phone. | "He takes it home; his daughter gets it on WhatsApp." |
| 2:40 | Stop. Q&A. | |

If time allows (or in Q&A), open **How it works** and turn on **Rules only**: "this is what happens when the AI is down, and it still works."

## Round 2: 6 minutes on stage, including Q&A

Aim for 3:30 of talk and demo, leaving about 2:30 for questions.

1. **Slide 1, 15 s.** Hook: "In one Maharashtra hospital audit, about one in six handwritten prescriptions was illegible. In a Kolkata study, over a third of patients understood their prescription poorly."
2. **Slides 2–3, 45 s.** User and pain, then the GP who used it and the 5 changes. This is your real-user evidence: lead with it.
3. **Live demo, 90 s.** Ramesh: speak → allergy caught → voice correction → confirm → Marathi explanation. Cut the PDF if short on time.
4. **Slides 5–6, 30 s.** "Scribes are built for the doctor; we close the loop with the patient. Families spread it."
5. **Slide 9, 20 s.** "Every service has a free fallback; you just saw the safety rules run without AI."
6. **Slide 11, 10 s.** The ask.

## Questions to expect, with straight answers

**"Which parts did you build yourselves?"**
Speaker labelling, the Marathi/Hindi/English parser (Roman and Devanagari, self-corrections), validation of every AI answer against what was said, suggest-not-edit, every safety rule, all patient-facing templates, the PDF, QR, health card, pharmacy flow, and an 80-sentence accuracy eval that fails CI if a wrong drug is ever saved. The APIs only do speech in, voice out, and the hard 30% of lines.

**"What happens if the voice or AI service fails?"**
After two STT failures it switches to browser speech and retries every 20 s. Understanding falls back to our rules parser if a call fails or takes over 4 s. TTS falls back to browser voices. The whole app runs with no key. Show it: the health chip says which provider is live.

**"Who exactly is your user?"**
A private GP in Pune or Mumbai seeing about 40 patients a day, speaking Marathi or Hinglish. The doctor pays; the elderly patient and their family benefit.

**"What if the AI writes the wrong drug?"**
It can't save one silently. An unclear name is asked ("Cefixime or Cefuroxime?"), never guessed. An AI change to a prescribed medicine is shown as a suggestion. The doctor confirms every prescription. Our eval counts wrong drugs saved and CI fails if it isn't 0. The first held-out run did save one wrong drug; we published it and fixed it.

**"Your eval is 100%. Isn't that too good?"**
Yes, and we say so: the main set is a regression set, and the held-out set scored 16/20 on its first run. Real OPD audio will score lower. Measuring that is the first pilot metric.

**"Eka Care / HealthPlix already do this. Why you?"**
They're built for the doctor's notes. Our output is for the patient too: their language, read aloud, teach-back, a phone page, a family WhatsApp. Marathi on both sides of one visit. We don't claim they can't build it; our edge is focus on the patient loop plus distribution through families.

**"Is it a medical device? Who's liable?"**
Today it's a drafting aid: the doctor checks and signs every prescription, and the safety rules only flag. We don't know yet how CDSCO would classify it. We'd get regulatory advice and a clinical review of the dose limits before charging anyone.

**"How do you handle consent and privacy?"**
Spoken consent before any patient audio, logged with time, language and who answered. A "no" switches to doctor-only dictation. Audio is never stored. Every record access is logged. Designed for the DPDP Act; India-hosted speech is on the roadmap.

**"What does it cost to run?"**
About ₹40–50 per clinic-day at 60 patients with every AI feature on, under ₹1 a visit, against ₹2,499 a month. Daily caps are on by default, and Sarvam AI is the rupee-priced fallback.

**"How many users do you have?"**
Be honest: one practising GP has used it, and their feedback shaped five changes. Add any other doctors or patients you've spoken to. No paying users yet; the 60-day, 50-clinic pilot is the next step.

**"What don't you know?"**
Accuracy in a noisy OPD, willingness to pay, whether patients actually open the phone page, native-speaker review of the Marathi, and regulatory classification (slide 10).

## Before you submit: fill in

- **Slide 3 (evidence):** add every real conversation you've had (doctors, chemists, patients, family carers), with a count and one line each. It's the weakest criterion for most teams.
- **Slides 4 and 6:** the pilot and year-2 figures (50 clinics, 60% retention, 1,000 doctors) are targets, and are labelled as such. Change them if you have your own.

## Where each number comes from

| Number | Source | Caveat to admit if asked |
|---|---|---|
| ~2 min consult | Irving et al., BMJ Open 2017, review of 67 countries | An average that mostly reflects busy public OPDs |
| 17.6% illegible (1 in 6) | Audit at a rural tertiary hospital in Western Maharashtra, Australasian Medical Journal 2011 (88 prescriptions) | One hospital, 2009–10 |
| 37% poor understanding, 20% excellent | Das, Kotal, Chatterjee, Indian J Pharmacol 2025;57:83–9 (380 patients, Kolkata) | One public hospital. Patients there asked for vernacular prescriptions and pictures |
| 13.86 lakh doctors | NMC data, Rajya Sabha unstarred Q.2042, 18 March 2025 | A December 2025 reply says 13.88 lakh; the government assumes 80% are available |
| 1.43 lakh active in Maharashtra, of ~2.1 lakh registered | Maharashtra Medical Council renewals (Free Press Journal, May 2026); NMC counted 2,09,540 in July 2024 | Not all are GPs in private OPDs |
| 43% of ailments treated by private doctors or clinics | MoSPI, NSS 75th round (2017–18) | 2017–18 data |
| HealthPlix 14,000+ doctors | healthplix.com | Self-reported; about 1% of India's doctors after years of work |
| ₹40–50 per clinic-day | OpenAI and Sarvam AI pricing pages, Nov 2026 | Our estimate at 60 patients a day |

**Removed because the source could not be confirmed:** "11.9% illegible in an eastern-India audit", "60% did not understand how often to take their medicine" (the paper reports 36.8% poor understanding), and "~42 patients a day" (the cited paper is a burnout survey; check the full text before using that figure). The old PDF deck and the /about page may still carry these.
