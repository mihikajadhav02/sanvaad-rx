# Demo clinic: today's queue

All data is fictional. Load `seed.json` on first start so the app opens with this queue.

**Doctor:** Dr. Anjali Deshpande, MBBS, MD (General Medicine), Reg. No. MMC-DEMO-04821
**Clinic:** Deshpande Family Clinic, Karve Road, Kothrud, Pune 411038

The doctor says **"Agla patient"** to move through the queue. Each patient shows off different features, so walking the queue once demonstrates the whole product.

| Token | Patient | Language | What this visit shows |
|---|---|---|---|
| 11 | **Ramesh Patil**, 58 M, diabetic + BP, penicillin allergy | Marathi | Marathi consent and consultation; **allergy caught** when the doctor says Amoxicillin; voice correction to Azithromycin; his voice reply from 27 Nov pre-fills complaints; Marathi explanation with a dose chart; son gets the WhatsApp copy |
| 12 | **Aarav Kulkarni**, 7 M, 22 kg | Marathi (mother speaks) | Mother gives consent; **child dose check** flags Paracetamol 650 mg; corrected to syrup dose in ml; mother gets the messages |
| 13 | **Mohammed Irfan Shaikh**, 34 M, new patient | Hindi / Hinglish | **New patient by voice**; **acidity template**; brand spoken → generic printed with brand in brackets; **2-day medical certificate by voice** |
| 14 | **Kamala Jadhav**, 67 F, heart stent, on Aspirin + Clopidogrel | Marathi | **Elderly + NSAID and bleeding-risk warnings** for Ibuprofen; switch to Paracetamol; **referral letter to orthopaedics by voice**; her 4 regular medicines stay untouched |
| 15 | **Sunita Deshmukh**, 42 F, hypothyroid | Marathi | **"Pichli dawai continue karo"** repeats her medicines for 3 months in one sentence; **lab order by voice** (TSH, Vitamin D); fastest visit on the timer |
| 16 | **Priya Sharma**, 29 F | English / Hinglish | **UTI template**; patient asks **"khaane se pehle ya baad?"** and gets an answer only from her prescription; asked **"Medicines from which shop?"** she names Karve Road Chemists; the clinic notes it and taps Send: the shop gets her medicines exactly as prescribed, and her WhatsApp says they are being kept ready there |

## Past patients (not in today's queue)
Two patients from earlier visits, to try **Find patient** (bottom bar, or `/`): **Vikas More**, 45 M, Marathi, back pain on 8 Oct; **Shalini Gokhale**, 61 F, Marathi, sulfa allergy, knee osteoarthritis, seen 2 Nov. Opening either adds them to today's list as token 17 onward.

## End of the day
After token 16 the doctor says **"Aaj ka summary"**: 6 patients seen, 1 allergy caught, 2 safety warnings, 1 certificate, 1 referral, 2 lab orders, average prescription time, and overdue follow-ups (Ramesh's HbA1c, Kamala's lipid profile).

## Suggested order for the 3-minute video
1. Ramesh (allergy catch + Marathi explanation): the hero moment, about 60 seconds.
2. Aarav (child dose check): 20 seconds.
3. Irfan (template + certificate): 25 seconds.
4. Sunita (continue medicines + timer): 15 seconds.
5. Priya (patient question + the shop she names): 25 seconds.
6. "Aaj ka summary" + health card: 15 seconds.

Kamala's visit can be cut from the video if time is short; keep her in the app for judges to try.

## What each patient's record holds
Each patient in `seed.json` has: header (name, age, sex, blood group, languages, ABHA status, phone), allergies with reaction, chronic conditions, current medicines (generic + brand), the last 3–5 vitals, recent visits, pending items, voice replies since the last visit, background (surgeries, family history, lifestyle) and family members who get messages. The `demo` block in each record lists what the patient and doctor say and what should happen, so it doubles as a test case.
