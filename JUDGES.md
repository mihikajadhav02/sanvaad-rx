# Sanvaad Rx: a 3-minute guide for judges

**Start:** `docker compose up --build`, then open **http://localhost:3000**. No keys are needed. All data is fictional.

**Fastest start:** click **🧭 Take a 2-minute tour** on the start screen (best right after a fresh start or Reset demo data).

## 1. Watch a full visit (no microphone needed)

On the home screen, click **▶ Watch sample visit**: it plays the patient who is up next, so pressing it again after each one walks the whole queue in order (11 → 16). The visit types itself and runs the real pipeline. Every line is spoken aloud in its speaker's voice, one after another. Sample visits use pre-recorded AI voices; your own speech uses OpenAI if a key is set, or the browser voice otherwise. No key is needed to hear them. **Safety alerts are never spoken in front of the patient**: they appear quietly for the doctor (a red pop-up and a flag by the medicine, with **Change** and **Override with reason**, and a soft chime); Settings → *Read safety alerts aloud* is off by default. The dark bar at the top shows each step. There is **no Doctor / Patient button**: watch each transcript line get its label (Doctor ⇄ / Patient ⇄) from what was said, and the draft fill itself.

| Click | What to look for |
|---|---|
| ▶ **11 Ramesh** | Marathi consent, then a natural consultation: the greeting, the doctor's questions, *"Chala, tapasu ya"* and his *"Nahi, kaph nahi"* never land in the draft. Amoxicillin gets a quiet **red alert: penicillin allergy** (*source: patient record: allergies*), only on the doctor's screen. The voice correction swaps in Azithromycin. **Approve gives a short readback and the final confirmation card** (allergies, medicines, follow-up; *"2 medicines, follow-up 5 December. Confirm?"*, five days from the day you run it), then Confirm. The **Hand to patient** panel appears (Print · WhatsApp · QR · Medicines from which shop? · Explain to patient; the PDF is the same document, from the patient's page or the print preview). Then the A4 print and PDF preview, then the **explanation in Marathi** with a 🌅 ☀️ 🌙 dose chart. His diabetes and BP medicines stay on the health card. |
| ▶ **12 Aarav** (7 y, weighed 22 kg at reception today) | His mother gives consent and answers the doctor. No weight is said, so the check uses the record: Paracetamol 650 mg gets a quiet **red alert: "22 kg → 220–330 mg per dose"** with the source **"22 kg (from record, today's date)"**. The correction to syrup 6.5 ml is accepted. |
| ▶ **13 Irfan** | New patient by voice. *"Smoking karte ho?"* / *"Haan, din mein paanch-chhe cigarette"* stays in the transcript. The acidity template prints `PANTOPRAZOLE 40 mg (Pan 40)`. A **2-day medical certificate** is made by voice. |
| ▶ **14 Kamala** (67 y, on Aspirin + Clopidogrel) | Ibuprofen raises two quiet alerts: a red **bleeding risk** alert (with her Aspirin and Clopidogrel), which blocks Approve until changed or overridden, and an amber **age 67 + painkiller** check, which does not block. She's switched to Paracetamol. Her answer *"Don mahine zale, thandit jasta dukhtat"* becomes "Pain, worse in the cold for 2 months". Her 4 regular medicines are untouched. |
| ▶ **15 Sunita** | The doctor asks whether she takes her tablets (labelled Doctor, not a patient question); her *"thakva yeto kadhi kadhi"* becomes the complaint "Fatigue". "Pichli dawai continue karo, teen mahine" repeats her medicines for 90 days in one sentence. TSH and Vitamin D are ordered. |
| ▶ **16 Priya** | *"Any chance you're pregnant?"* records nothing; her *"No fever. Not pregnant."* records "not pregnant" on her health card and adds no complaint. UTI template: Nitrofurantoin twice daily after food, plus a urine routine test. She asks *"Ye goli khaane se pehle leni hai ya baad mein?"* and the answer comes only from her prescription: *"khaane ke baad"*. Before that, the clinic screen asks **"Medicines from which shop?"**: she names *Karve Road Chemists*, the clinic notes it, and **Send to Karve Road Chemists** opens WhatsApp with her medicines exactly as prescribed (brands included, no prices). Her own WhatsApp message gets one line, *"Medicines being kept ready at Karve Road Chemists."* Then the WhatsApp share, and finally **"Aaj ka summary"**: 6 patients, 1 allergy caught, 2 safety warnings, 1 certificate, 1 referral, 2 lab orders, Ramesh's HbA1c overdue. Play the six samples in order to see the full day. |

Every sample ends with the **patient view**: the explanation in the patient's language and **WhatsApp share** links for the patient and family. On your own approved prescription, click **Explain to the patient** in the Hand to the patient panel. Switch between मराठी / हिंदी / English and play it aloud. In **Any question?**, try `khaane se pehle ya baad?`, `ही गोळी कधी घ्यायची?` or `kitne din leni hai?`, which are answered from the prescription. Then try `daaru pi sakta hoon?`, which is sent to the doctor: it appears under **📨 Questions** (count badge) and in the health card's Pending box. Answer it there (type `nahi` or tap **Nahi**), and the patient page shows *"Nahi, mat lijiye."* with **Send on WhatsApp**. During a visit, type a question such as `Goli jevnachya aadhi ki nantar ghyaychi?`: it appears above the draft in English; answer `khaane ke baad` and the draft's food column fills in and the patient hears the answer in Marathi.

Kamala's sample also shows the **referral letter** to orthopaedics, and Sunita's and Priya's show the **lab order**, in the print preview tabs.

In Ramesh's or Kamala's patient view, scroll to **Today's reminders** (▶ Play today's reminder) and the **refill alert** (e.g. "Metformin runs out in 12 days (estimated)"; re-ordering is being redesigned). The demo records have fixed past dates, so the number of days depends on when you run it, and Kamala's regular medicines already show as run out.

Afterwards, click **📊 Aaj ka summary** (or say it). Open **Settings** to see the access log (every read and write), latency, and **Reset demo data**.

## 2. Try your own sentences (type them, or use the mic in Chrome/Edge)

Open a patient and give consent (Yes). Then type a line and press **Enter**: the doctor's or the patient's, in any order, as in a real conversation. Each line is labelled automatically; tap the label (**Doctor ⇄**) to flip it, and the draft is re-worked. Try a patient line like `Mala don divas pasun taap aahe` or `Nahi, ulti nahi zali` (no vomiting is added), a doctor question like `Kab se taap aahe?`, and `Main Pantoprazole 40 le raha hoon` (the patient mentions a medicine: **Add to prescription** or **Current medicine?**). Edit a medicine by tap, then say a different frequency for it: your edit stays (**edited by doctor**). Settings → **Automatic speakers (beta)** off brings back the Doctor / Patient toggle.

**Doctor, Hinglish:**
- `Paracetamol 650 din mein teen baar paanch din khaane ke baad`
- `Paracetamol 650 nahi, 500` → only 500 remains (with the Doctor / Patient toggle, the readback says 500)
- `Amoxicillin... nahi, Azithromycin 500 roz ek baar teen din`
- `Pantoprazole 40 add karo, subah khaali pet` · `Nahi, do baar` · `Paracetamol hatao`
- `BP 132/84, temperature 100.4` · `CBC aur sugar test likho` · `Follow-up 5 tarikh`
- `Undo karo` (or ↶ Undo) after any line: it is undone and read back
- `Do din ka medical certificate banao, aaram ke liye` · `Prescription banao` · **Approve** (or `Prescription theek hai`; a bare `Theek hai` / `Haan` never acts, because patients say it too) → Confirm · `Print karo` · `PDF download karo` · `WhatsApp bhejo` · `Agla patient`

**Doctor, Marathi:**
- `Paracetamol 650 teen vela paach divas jevnanantar`
- `पॅरासिटामॉल साडेसहाशे दोन वेळा पाच दिवस जेवणानंतर`
- `Amoxicillin kadha` · `ऑर्थोपेडिकला रेफरल लेटर बनवा` · `पुढचा रुग्ण`

**Doctor, Hindi (Devanagari):**
- `पैरासिटामोल 650 दिन में तीन बार पांच दिन खाने के बाद`
- `पैरासिटामोल 650 नहीं 500` · `प्रिस्क्रिप्शन बनाओ`

**Doctor, English:**
- `Cetirizine 10 at night for 5 days` · `Ibuprofen 400 twice daily for 3 days` (try it on Kamala) · `Ramesh ka summary`

**Patient lines:**
- Marathi: `Don divas zale taap aahe, ratri khokla yeto, ghasa dukhto`
- Hindi: `ek hafte se pet mein jalan hai, khatti dakaar aati hai`
- English: `burning urination for two days`

You'll get an English complaint summary, and the original words are kept.

**Edit by tap:** tap any medicine row to change the name (autocomplete), strength, dose, when, days, food or brand. Use "+ Add medicine" for a new one. Vitals, findings, diagnosis, tests, advice and the follow-up date are click-to-edit. Safety warnings update as you change a field: on Kamala, add *Brufen 400* and watch the bleeding-risk flag appear.

**Voice extras (need a mic):** start talking while it reads back, and it stops and listens. Say *"Marathi mein bolo"* to switch the patient's language. Mumble or cough, and it says *"Phir se boliye"* and changes nothing. In Settings → My vocabulary, add your own spelling for a medicine.

**Lab report photo (needs a key):** click **📷 Lab report** and pick a photo of a lab report. The values appear marked "from report photo, check values", and only the ones you leave ticked are saved.

## 3. Safety checks to try

- **Danger signs:** on any patient (after consent), type `Seene mein dard ho raha hai, saans phool rahi hai`: a red DANGER SIGN banner appears with a soft chime (not spoken), and the patient's page shows "call 108 / go to the nearest hospital" in their language. `Seene mein dard nahi hai` is not flagged.

- On **Ramesh**: `Augmentin 625 do baar paanch din` → red, penicillin class.
- On **Aarav**: `Ibuprofen 400 teen baar` → a quiet red alert, child dose with the safe range and the weight's source. On a child with no weight in the last 30 days you get **"Weight needed"** instead; say `wazan 18 kilo` and the dose is checked against that.
- On any patient: `Dolo 650 teen baar paanch din. Crocin 500 do baar teen din` → red duplicate.
- On any patient: `Cefuxime 200 do baar` → red, "Cefixime ya Cefuroxime?" (it asks instead of guessing).
- On **Sunita**: say or type `Patient pregnant hai, saat mahine`, then `Ibuprofen 400 do baar teen din` → red, pregnancy third trimester (a demo list that needs clinical review). The Alerts box shows the status, with a dropdown to change it.

Red items block **confirmation** until removed or overridden with a reason. Nothing prints, downloads or sends before the card is confirmed. Try `Print karo` before confirming. WhatsApp opens with the message ready; real WhatsApp Business sending is out of scope.

## Notes

- **Voice without a key** works in Chrome or Edge. In Firefox, type or use the sample visits. With `OPENAI_API_KEY` in `.env`, voice works in any browser.
- **Readback voices** for the doctor are the browser's own voices, so they vary by computer (▶ Replay repeats the last one).
- **No sound?** If your browser blocks autoplay, the patient view shows a big **▶ Play explanation** button. Tap it.
- **Patient voice:** with `OPENAI_API_KEY` set, explanations use an OpenAI voice (labelled AI-generated). Without a key, the browser's voice is used; with no Marathi voice, a Hindi voice reads the Devanagari text and the screen says so.
- **WhatsApp is not sent automatically:** for the patient and for the shop, WhatsApp opens with the message ready for a person at the clinic to send. The seeded shops' numbers are made up.
- **Accuracy:** `npm run eval` scores 60 sentences in Marathi, Hindi / Hinglish and English plus a 20-sentence held-out set written by someone else, and prints "wrong drugs saved" (must be 0). See [eval/RESULTS.md](eval/RESULTS.md) and [eval/RESULTS-heldout.md](eval/RESULTS-heldout.md), where the first held-out run is kept as it came out (16/20, one wrong drug that is now fixed).
