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

Without a key the app uses browser speech recognition (Chrome or Edge), rule-based understanding and browser voices. With `OPENAI_API_KEY` set it uses OpenAI for all three. The key is read only on the server and never sent to the browser.

Demo shortcut: `http://localhost:3000/?open=p-ramesh` opens a patient directly.
