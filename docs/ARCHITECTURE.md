# Sanvaad Rx: architecture

How the code fits together. The [README](../README.md) covers what the app does and how to run it. Every file and function named here exists in the repo; run `grep` on any name to find it.

## Shape

- **One Node 22 process** (Express 5), started by `server/index.js`. It serves the JSON API under `/api`, server-rendered print pages and PDFs, and the static browser app in `public/`.
- **No build step.** The browser code is plain ES modules: `public/js/app.js` is the doctor's workspace, and `public/js/patient.js` is the patient's page.
- **No database server.** One JSON file, `data/store.json` (or `$DATA_DIR/store.json`), is written atomically: a temp file, then a rename (`server/store.js`). It is built from `demo-data/seed.json` on first start and by **Reset demo data**.
- **Three runtime dependencies:** `express`, `pdfkit`, `qrcode-generator`. OpenAI is called with `fetch` from `server/providers/`. The key is read only in `server/config.js` (`getOpenAIKey`) and never sent to the browser.

```
browser (public/)                         server/
  app.js  ── POST /api/visits/:id/utterance ──►  visits.js ─┬─ conversation.js  (who said it, draft rebuild)
  voice.js ─ POST /api/stt (audio clip) ──────►             ├─ understanding.js ─┬─ parser.js + drugs.js  (rules)
  patient.js ─ /api/visits/:id/explain, question,           │                    └─ providers/openai-llm.js
               questions, aftercare, share                  ├─ safety.js, emergency.js   (plain code only)
  app.js ───── /api/visits/:id/pharmacy (shop named)        ├─ lang.js, questions.js     (fixed templates)
                                                            ├─ pharmacy.js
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

- `POST /api/visits/:id/approve` and `GET /api/visits/:id/confirm-card` lead to `POST /api/visits/:id/confirm`. Nothing leaves before confirmation: print pages, the PDF and the QR code answer 403 for an unconfirmed visit, and share and recording the shop answer 409.
- On confirmation, `applyVisitToRecord` (`server/record.js`) writes the visit into the patient's record. `POST /api/visits/:id/amend` opens a new version with a reason, and `reviseVisitInRecord` updates the record in place.
- Patient-facing text comes from fixed templates: explanations and consent in `server/lang.js`, answers to questions and the WhatsApp message in `server/questions.js`. It is never free AI text.
- `GET /api/visits/:id/share` builds the WhatsApp message (`shareMessage`) with the patient link and, when the patient named a shop, one line "Medicines being kept ready at <shop>" (`READY_AT`).

## Pharmacy data flow

One question on the clinic screen and one WhatsApp message. `server/pharmacy.js` and the pharmacy routes in `server/visits.js`; the UI is the shop row of the **Hand to the patient** panel (`renderShop`, `saveShop` in `public/js/app.js`).

| Step | Code | Notes |
|---|---|---|
| Typing aid | `GET /api/pharmacies` | known shops' `id` and `name` only, A to Z (never ranked or suggested) |
| The patient names the shop | `POST /api/visits/:id/pharmacy` `{ name, phone? }` | 409 before confirmation, while amending, or with no medicines; 400 for an empty name or a phone that isn't 10–13 digits. `findPharmacy` matches a seeded shop by name and fills in its number. Stored as `session.pharmacy` and on the visit: `{ name, phone, pharmacyId, at, namedBy: 'patient' }`; the last one wins |
| The shop's message | `pharmacyMessage` (`shopFor` in `visits.js`), returned by the POST, the visit view (`visit.pharmacy`) and `/share` | first name + last initial, then each medicine as `rxText` (`server/print.js`) prints it: brand kept, no quantities, prices or substitutes. `wa.me/<number>?text=…`, or `wa.me/?text=…` with no number |
| PDF link in the shop's message | `shopFor(s, req)`: POST and `GET /api/visits/:id/pharmacy`, `/share` | `Prescription (PDF): <publicBase>/print/visit/:id/rx.pdf`; the visit view's copy has no link (no request to take the address from), so the clinic screen fetches `GET /visits/:id/pharmacy` once |
| Buy online | `resolveLinks` (`server/pharmacy-lookup.js`) → `onlineMessages(draft, lang, resolved)` → `shareMessage(..., { online })` | per medicine and site: saved table (`demo-data/pharmacy-links.json`, `scripts/find-pharmacy-links.mjs`) → live lookup of PharmEasy's public search page (`lookupLive`, in-memory cache, `PHARMACY_LIVE_LOOKUP`) → search link. `matchesTerm` accepts only the exact brand and strength |
| The patient's message | `shareMessage(..., { pharmacy })` | one line, `READY_AT[lang]` |
| Day summary | `computeDaySummary` | `toPharmacy`: today's visits with a shop |
| Refill (kept for later) | `POST /api/patients/:id/refill-order` | unchanged, not called by any page now: `pharmaciesFor`, `parsePharmacyChoice`, `orderSent` |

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
- `visits` (with `pharmacy` when the patient named a shop), `documents`, `orders` (refill re-orders only), `vocabulary` (the doctor's spellings and "Add to my medicines" entries with `own: true`, loaded by `setCustomVocabulary` in `server/drugs.js`), `settings`, `accessLog`, `metrics`.

## Routes

Under `/api`, from `server/index.js`: `GET /health`, `GET /state`, `GET /patients/:id`, `POST /parse`, `POST /safety`, `POST /queue/:id/open`, `GET /patients/:id/export`, `GET /access-log`, `POST /reset`, `GET /visits/:visitId/qr.svg`.

Under `/api`, from `server/visits.js`:

- **Visit:** open, get, consent, utterance, edit, undo, move-last, lines/:lineId/speaker, refresh, override, suggestions/:sid, drug-mentions/:mid, readback, approve, confirm-card, confirm, amend, fhir.
- **Patient side:** explain, question, questions/:qid/answer, questions, aftercare, played, share; `GET /questions/inbox`.
- **Pharmacy:** `GET /pharmacies`, `POST` and `GET /visits/:id/pharmacy`, `POST /patients/:id/refill-order` (kept for later).
- **Other:** `POST /patients`, `POST /patients/:id/pregnancy`, `/visits/:id/lab-photo`, `/visits/:id/lab-values`, `/vocabulary` (GET, POST, DELETE `/:term`), `GET /drugs`, `GET /day-summary`, `POST /command`, `POST /stt`, `/tts`, `/tts/preview`, `GET /tts/:hash.mp3`, `/settings/clinic`, `/settings/signature`, `/settings/voices`, `/metrics`, `/metrics/latency`.

Pages: `/` (workspace), `/about`, `/p/:visitId` (patient page and its own `manifest.webmanifest`), and `/print/visit/:visitId/rx`, `rx.pdf`, `doc/:index`, `lab`.

## Tests and eval

- `npm test` runs every `test/*.test.js` with `node:test`. `test/helpers/server.js` starts a real server on a free port with a temporary data directory and `SANVAAD_SKIP_DOTENV=1`, so the HTTP tests never use a key.
- The suites for the 12 December changes: `test/alert-tiers.test.js`, `test/suggest-not-edit.test.js`, `test/emergency.test.js`, and the "Add to my medicines", consent and pharmacy tests in `test/visits.test.js` and `test/day-pharmacy.test.js`.
- `npm run eval` (`eval/run.mjs`, scoring in `eval/score.mjs`) runs `eval/cases.json` and `test/eval/heldout.json` through the rules parser and, with `--openai`, through `understandDoctorLine`. It exits 1 if any wrong drug is saved.

## Known gaps in the code

- `doctorOp` (used when a line is relabelled to doctor, by a tap or the AI pass) calls `understandDoctorLine` without `splitAiEdits` and without the **Rules only** flag. So those lines are applied directly, never as suggestions.
- The shop's WhatsApp message is in English only.
