# Sanvaad Rx: architecture

How the code fits together. The [README](../README.md) covers what the app does and how to run it. Every file and function named here exists in the repo; run `grep` on any name to find it.

## Shape

- **One Node 22 process** (Express 5), started by `server/index.js`. It serves the JSON API under `/api`, server-rendered print pages and PDFs, and the static browser app in `public/`.
- **No build step.** The browser code is plain ES modules: `public/js/app.js` is the doctor's workspace, and `public/js/patient.js` is the patient's page. `public/cart.html` and `public/pharmacy.html` are self-contained pages with inline scripts.
- **No database server.** One JSON file, `data/store.json` (or `$DATA_DIR/store.json`), is written atomically: a temp file, then a rename (`server/store.js`). It is built from `demo-data/seed.json` on first start and by **Reset demo data**.
- **Three runtime dependencies:** `express`, `pdfkit`, `qrcode-generator`. OpenAI is called with `fetch` from `server/providers/`. The key is read only in `server/config.js` (`getOpenAIKey`) and never sent to the browser.

```
browser (public/)                         server/
  app.js  ── POST /api/visits/:id/utterance ──►  visits.js ─┬─ conversation.js  (who said it, draft rebuild)
  voice.js ─ POST /api/stt (audio clip) ──────►             ├─ understanding.js ─┬─ parser.js + drugs.js  (rules)
  patient.js ─ /api/visits/:id/explain, question,           │                    └─ providers/openai-llm.js
               cart, orders, pharmacy/*                     ├─ safety.js, emergency.js   (plain code only)
  cart.html ── /api/visits/:id/cart, pharmacy/order         ├─ lang.js, questions.js     (fixed templates)
  pharmacy.html ─ /api/pharmacy/:id/orders, status          ├─ pharmacy.js
                                                            ├─ record.js, healthcard.js, aftercare.js, day.js
                                                            └─ store.js  ──►  data/store.json
```

## One doctor line, end to end

`POST /api/visits/:id/utterance` in `server/visits.js` handles typed and spoken lines alike.

1. **Speech to text** (spoken lines only). `public/js/voice.js` cuts clips at pauses (`ClipEngine`, energy-based voice detection in `public/js/vad.js`) and sends each clip to `POST /api/stt`. The server sends the clip to OpenAI with a keyword list of drug names (`sttKeywords` in `server/providers/openai-stt.js`) and drops the audio. Without a key, `BrowserEngine` uses the Web Speech API.
2. **Who said it.** With automatic speakers (`s.auto`), `classifySpeaker` in `server/conversation.js` labels the line from its words. With a key, `POST /api/visits/:id/refresh` later runs one OpenAI pass over the whole conversation (`labelSpeakers`); a pass is cached by content and dropped if a newer one started.
3. **Danger signs first.** Patient lines and questions go through `findDangerSigns` (`server/emergency.js`) before any AI. `recordEmergency` keeps acute signs in `s.emergency` (a red banner for the doctor, 108 for the patient) and on-effort signs in `s.watch` (an amber note for the doctor only).
4. **Understanding.** `understandDoctorLine` (`server/understanding.js`):
   - always runs the rules parser (`parseDoctor`);
   - returns the rules result when there is no key, **Rules only** is on, the line has no medicines, the line is clean (`needsLLM` finds no correction word, unclear name, missing field or unplaced number), or the daily cap is reached;
   - otherwise calls `extractMedicines` (strict JSON schema, 4 s timeout). `llmToActions` then validates the answer: names must resolve in the drug list, numbers must have been said (`numbersSaid`), and a brand is kept only if it was spoken. Any error or timeout falls back to the rules result.
5. **Suggest, don't edit.** `splitAiEdits` compares the AI's draft with the rules parser's literal reading. An AI change to a medicine already on the draft that the literal reading does not make is held back as a pending suggestion in `s.suggestions`. `POST /api/visits/:id/suggestions/:sid` applies it (**Use**) or dismisses it (**Keep mine**).
6. **Apply.** `applyActions` (`server/draft.js`) turns actions into a new draft. With automatic speakers, the line's effect is stored as an op, and `rebuildDraft` (`server/conversation.js`) replays every spoken op in order and then the doctor's manual edits, so hand edits always win.
7. **Safety.** `checkSafety` (`server/safety.js`) runs on every rebuild and returns flags with `severity` (`red` / `yellow` / `amber`), `blocking`, `alert`, `rule` and `source`. `freshAlerts` returns each new red flag once per visit for the pop-up. `canApprove` is false while any flag is blocking, and an override with a reason (`POST /api/visits/:id/override`) clears `blocking`.
8. **Response.** The response carries the visit view, the changes, any new alerts and suggestions, and an `understanding` block (engine, reason or fallback, ms) that the "heard in" chip and **Settings › Under the hood** panel show.

Patient lines with automatic speakers never add a medicine. A drug they mention becomes a `drugMentions` entry that the doctor resolves as **Add to prescription** or **Current medicine** (`POST /api/visits/:id/drug-mentions/:mid`).

## Approval and hand-over

- `POST /api/visits/:id/approve` and `GET /api/visits/:id/confirm-card` lead to `POST /api/visits/:id/confirm`. Nothing leaves before confirmation: print pages, the PDF and the QR code answer 403 for an unconfirmed visit, and share, cart and pharmacy orders answer 409.
- On confirmation, `applyVisitToRecord` (`server/record.js`) writes the visit into the patient's record. `POST /api/visits/:id/amend` opens a new version with a reason, and `reviseVisitInRecord` updates the record in place.
- Patient-facing text comes from fixed templates: explanations, teach-back and consent in `server/lang.js`, answers to questions and the WhatsApp message in `server/questions.js`. It is never free AI text.
- `GET /api/visits/:id/share` builds the WhatsApp message (`shareMessage`) with the patient link and, when the cart has a generic estimate, that estimate and the cart link.

## Pharmacy data flow

All in `server/pharmacy.js` and the pharmacy routes in `server/visits.js`. It is a demo: nothing leaves the server.

| Step | Code | Notes |
|---|---|---|
| Quantities | `orderLines(draft)` | doses a day × days (tablets / capsules), `1 bottle` for a syrup, otherwise `as prescribed` |
| Cost estimate and cart | `cartFor(draft)` → `GET /api/visits/:id/cart` | `PRICE` table (₹ per unit, generic and brand, 28 generics) and `SYRUP_PRICE`; returns `totalGeneric`, `totalBrand`, `complete`, `demo: true` |
| Nearby pharmacies | `POST /api/pharmacy/pincode` → `parsePincode`, `pharmaciesFor` | pharmacies in that pincode, else all, sorted by distance |
| Patient's choice | `POST /api/visits/:id/pharmacy/order` → `parsePharmacyChoice` | by name or position; not understood → 422 and asked again. `pharmacyId: 'online'` is the cart page's order, with `choice: generic | brand` |
| Order record | pushed to `db.orders` | `{ id, visitId, patientId, pharmacyId, pharmacy, items, status, chosenBy: 'patient', … }` |
| Chemist view | `GET /api/pharmacy/:pharmacyId/orders`, page `/pharmacy/:id` | patient shown as first name + last initial; `ORDER_STATUS` = received → ready → collected |
| Status change | `POST /api/pharmacy/orders/:orderId/status` | 400 for any other status; the patient's page polls `GET /api/visits/:id/orders` |
| Refill | `POST /api/patients/:id/refill-order` | regular medicines due (`refillStatus` in `server/aftercare.js`), 30-day quantity |

**Production plan (not built):** replace `cartFor` and the `online` branch of the order route with a licensed e-pharmacy partner adapter (live prices, cart at the partner, prescription check before dispatch, delivery status back). Give each chemist a login instead of the private link.

## Providers and fallbacks

`providerStatus()` (`server/config.js`) reports `voice: openai | browser`, `understanding: openai | rules` and `tts: openai | browser` for `/api/health` and the header chip. `server/usage.js` keeps daily counts (`allow`, `count`) against `DAILY_STT_LIMIT`, `DAILY_TTS_LIMIT` and `DAILY_LLM_LIMIT`. Lab photos and the doctor-side translation count towards the understanding cap.

| Provider | File | Fallback (where) |
|---|---|---|
| Speech-to-text | `providers/openai-stt.js` | browser speech, with a background retry of OpenAI every 20 s (`sttFailed`, `probeOpenAI` in `public/js/app.js`) |
| Understanding | `providers/openai-llm.js` `extractMedicines` | rules result (`understandDoctorLine`) |
| Speaker re-check | `providers/openai-llm.js` `labelSpeakers` | word rules only (`/visits/:id/refresh` returns `pass: 'rules' / 'limit' / 'failed' / 'stale'`) |
| Doctor translation | `providers/openai-llm.js` `translateForDoctor` | `questionGist` or the original text (`translateLater`) |
| Text-to-speech | `providers/openai-tts.js` (disk cache in `$DATA_DIR/tts-cache`) | browser `speechSynthesis` (`public/js/patient-voice.js`, `public/js/tts.js`) |
| Vision | `providers/openai-vision.js` | 503 "OpenAI key not set", and the doctor types the values (`/visits/:id/lab-photo`) |
| Sample voices | `public/audio/samples/manifest.json` (Sarvam, recorded offline) | OpenAI text-to-speech, then the browser voice (`public/js/line-voice.js`) |

## Data model (in `store.json`)

- `doctor`, `templates`, `pharmacies`, `patients` (by id: allergies, conditions, current medicines, vitals, visits, family, consents, …) and `queue`: seeded from `demo-data/seed.json`.
- `sessions`: in-progress and confirmed visits by id. Each holds the transcript, the draft, `ops` (automatic speakers), `history` (Doctor / Patient toggle), the consent, `suggestions`, `drugMentions`, `questions`, `emergency`, `watch` and `alertedFlags`.
- `visits`, `documents`, `orders`, `vocabulary` (the doctor's spellings and "Add to my medicines" entries with `own: true`, loaded by `setCustomVocabulary` in `server/drugs.js`), `settings`, `accessLog`, `metrics`.

## Routes

Under `/api`, from `server/index.js`: `GET /health`, `GET /state`, `GET /patients/:id`, `POST /parse`, `POST /safety`, `POST /queue/:id/open`, `GET /patients/:id/export`, `GET /access-log`, `POST /reset`, `GET /visits/:visitId/qr.svg`.

Under `/api`, from `server/visits.js`:

- **Visit:** open, get, consent, utterance, edit, undo, move-last, lines/:lineId/speaker, refresh, override, suggestions/:sid, drug-mentions/:mid, readback, approve, confirm-card, confirm, amend, fhir.
- **Patient side:** explain, teachback, question, questions/:qid/answer, questions, aftercare, played, share; `GET /questions/inbox`.
- **Pharmacy:** `POST /pharmacy/pincode`, `POST /visits/:id/pharmacy/order`, `GET /visits/:id/cart`, `GET /visits/:id/orders`, `GET /pharmacy/:pharmacyId/orders`, `POST /pharmacy/orders/:orderId/status`, `POST /patients/:id/refill-order`.
- **Other:** `POST /patients`, `POST /patients/:id/pregnancy`, `/visits/:id/lab-photo`, `/visits/:id/lab-values`, `/vocabulary` (GET, POST, DELETE `/:term`), `GET /drugs`, `GET /day-summary`, `POST /command`, `POST /stt`, `/tts`, `/tts/preview`, `GET /tts/:hash.mp3`, `/settings/clinic`, `/settings/signature`, `/settings/voices`, `/metrics`, `/metrics/latency`.

Pages: `/` (workspace), `/about`, `/p/:visitId` (patient page and its own `manifest.webmanifest`), `/cart/:visitId`, `/pharmacy/:id`, and `/print/visit/:visitId/rx`, `rx.pdf`, `doc/:index`, `lab`.

## Tests and eval

- `npm test` runs every `test/*.test.js` with `node:test`. `test/helpers/server.js` starts a real server on a free port with a temporary data directory and `SANVAAD_SKIP_DOTENV=1`, so the HTTP tests never use a key.
- The suites for the 12 December changes: `test/alert-tiers.test.js`, `test/suggest-not-edit.test.js`, `test/emergency.test.js`, and the "Add to my medicines", consent and pharmacy tests in `test/visits.test.js` and `test/day-pharmacy.test.js`.
- `npm run eval` (`eval/run.mjs`, scoring in `eval/score.mjs`) runs `eval/cases.json` and `test/eval/heldout.json` through the rules parser and, with `--openai`, through `understandDoctorLine`. It exits 1 if any wrong drug is saved.

## Known gaps in the code

- `GET /api/pharmacy/:pharmacyId/orders` spreads the whole order (`...o`), so the response includes `visitId` and `patientId`, more than `pharmacy.html` shows. There is no login on it.
- `doctorOp` (used when a line is relabelled to doctor, by a tap or the AI pass) calls `understandDoctorLine` without `splitAiEdits` and without the **Rules only** flag. So those lines are applied directly, never as suggestions.
- `public/cart.html` is English only and always orders with `lang: 'en'`.
