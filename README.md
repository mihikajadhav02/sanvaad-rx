# Sanvaad Rx

Voice-first prescription and patient-record assistant for Indian OPD doctors (prototype). The full brief is in [BRIEF.md](BRIEF.md). Demo data is in [demo-data/](demo-data/), and all of it is fictional.

## Run

```sh
npm install
cp .env.example .env   # optional: add OPENAI_API_KEY; the app works without it
npm start              # http://localhost:3000
npm test               # needs no API keys
```

On first start the local store (`data/store.json`, git-ignored) is built from `demo-data/seed.json`. You can restore it from Settings → **Reset demo data**.

Without a key the app uses browser speech recognition (Chrome or Edge), rule-based understanding and browser voices. With `OPENAI_API_KEY` set, speech-to-text uses OpenAI (`gpt-transcribe` by default, any browser including Firefox); OpenAI understanding and text-to-speech follow in Phase 5. The key is read only on the server and never sent to the browser. The header chip shows which voice engine is live, and falls back to browser speech if OpenAI fails.

## Voice

- **Tap** the mic to listen continuously; the clip is sent as soon as you pause (~0.55 s). **Hold** the mic (or Space) for push-to-talk.
- Pick **Doctor / Patient** for who is speaking. Patient audio needs spoken or tapped consent first (for a child, the parent).
- Each line is read back in short Hinglish in its final form, so self-corrections such as "650 nahi, 500" or "Amoxicillin… nahi, Azithromycin" read back only the corrected value.
- "Prescription banao" reads every medicine; after each one there is a short gap to say "nahi, do baar".
- Latency (doctor stops speaking → readback starts) is shown next to the mic ("heard in 1.2 s"), logged on the server console, and summarised in Settings.
- Raw audio is never stored: it is held in memory only until it is transcribed.


Demo shortcut: `http://localhost:3000/?open=p-ramesh` opens a patient directly.
