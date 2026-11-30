// Records every spoken line of the six ▶ sample visits with Sarvam Bulbul v3 into
// public/audio/samples/ (+ manifest.json), so the samples play natural voices with no key.
//
//   SARVAM_API_KEY in .env (never printed)  ·  node scripts/record-sample-voices.mjs [--reuse dir]
//
// The lines, voices and spoken forms come from demo-data/seed.json and demo-data/sample-speech.json.
// A clip that already exists (same provider, model, voice, language and spoken text = same file
// name) is not recorded again. --reuse <dir>: copy approved preview clips named in REUSE below.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public/audio/samples');
const MODEL = 'bulbul:v3';
const URL = 'https://api.sarvam.ai/text-to-speech';

export function sampleLines() {
  const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'demo-data/seed.json'), 'utf8'));
  const sp = JSON.parse(fs.readFileSync(path.join(ROOT, 'demo-data/sample-speech.json'), 'utf8'));
  const strip = (t) => String(t).replace(/^\([^)]*\)\s*/, '').trim();
  const lines = [];
  for (const p of seed.patients.filter((x) => x.demo && sp.voices[x.id])) {
    const d = p.demo;
    const add = (role, text) => {
      const t = strip(text);
      if (!lines.some((l) => l.patientId === p.id && l.role === role && l.text === t)) {
        lines.push({ patientId: p.id, role, text: t, spoken: sp.lines[t] || t, voice: role === 'doctor' ? sp.voices.doctor : sp.voices[p.id], lang: sp.languageCode[p.id] });
      }
    };
    // The natural consultation (demo.dialogue) when the sample has one; the older keys otherwise.
    const talk = Array.isArray(d.dialogue) && d.dialogue.length ? d.dialogue : null;
    if (talk) {
      const opener = talk.find((l) => l.newPatient);
      if (opener) add('doctor', opener.text);
      for (const t of sp.runtime[p.id]?.consent || []) add('patient', t);
      for (const l of talk.filter((x) => !x.newPatient)) add(l.who === 'D' ? 'doctor' : 'patient', l.text);
    } else {
      if (d.doctorStarts) add('doctor', d.doctorStarts);
      for (const t of sp.runtime[p.id]?.consent || []) add('patient', t);
      if (d.patientSays) add('patient', d.patientSays);
      if (d.doctorSays) add('doctor', d.doctorSays);
      if (d.thenDoctorSays) add('doctor', d.thenDoctorSays);
    }
    for (const t of sp.runtime[p.id]?.teachBack || []) add('patient', t);
    if (d.patientAsks) add('patient', d.patientAsks);
    if (d.thenPatientSays) add('patient', d.thenPatientSays);
    for (const t of sp.runtime[p.id]?.order || []) add('patient', t);
  }
  return lines;
}
export const fileFor = (l) => `${createHash('sha256').update(JSON.stringify(['sarvam', MODEL, l.voice, l.lang, l.spoken])).digest('hex').slice(0, 20)}.mp3`;

// Approved previews (private/voice-previews/v3-sarvam): identical requests, so the files are reused.
const REUSE = {
  '1-marathi-doctor-anjali-shreya.mp3': ['p-ramesh', 'doctor', 'Temperature 100.4'],
  '2-marathi-patient-ramesh-anand.mp3': ['p-ramesh', 'patient', 'Don divas'],
  '3-hindi-patient-irfan-rehan.mp3': ['p-irfan', 'patient', 'Doctor sahab'],
  '4-marathi-patient-kamala-rupali.mp3': ['p-kamala', 'patient', 'Gudghe'],
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (fs.existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));
  const key = process.env.SARVAM_API_KEY;
  const reuseDir = process.argv.includes('--reuse') ? process.argv[process.argv.indexOf('--reuse') + 1] : null;
  fs.mkdirSync(OUT, { recursive: true });
  const lines = sampleLines();
  let calls = 0, reused = 0, kept = 0, chars = 0;
  for (const l of lines) {
    l.file = fileFor(l);
    const dest = path.join(OUT, l.file);
    if (fs.existsSync(dest)) { kept++; continue; }
    const pre = reuseDir && Object.entries(REUSE).find(([, [pid, role, start]]) => pid === l.patientId && role === l.role && l.text.startsWith(start));
    if (pre && fs.existsSync(path.join(reuseDir, pre[0]))) {
      fs.copyFileSync(path.join(reuseDir, pre[0]), dest);
      reused++;
      continue;
    }
    if (!key) throw new Error('SARVAM_API_KEY is not set (needed for lines not recorded yet)');
    const res = await fetch(URL, {
      method: 'POST',
      headers: { 'api-subscription-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: l.spoken, language_code: l.lang, model: MODEL, speaker: l.voice, output_audio_codec: 'mp3', speech_sample_rate: 24000 }),
    });
    calls++;
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Sarvam ${res.status} for "${l.text}": ${JSON.stringify(body.error || body).slice(0, 200)}`);
    fs.writeFileSync(dest, Buffer.from(body.audios.join(''), 'base64'));
    chars += l.spoken.length;
  }
  let bytes = 0;
  for (const l of lines) bytes += l.bytes = fs.statSync(path.join(OUT, l.file)).size;
  const manifest = {
    about: 'Pre-recorded AI voices for the ▶ sample visits (generated with Sarvam Bulbul v3). Played before OpenAI TTS or the browser voice. Rebuild: node scripts/record-sample-voices.mjs',
    provider: 'sarvam', model: MODEL, providerLabel: 'Sarvam Bulbul',
    lines: lines.map(({ patientId, role, text, spoken, voice, lang, file, bytes: b }) => ({ patientId, role, text, spoken, voice, lang, file, bytes: b })),
  };
  fs.writeFileSync(path.join(OUT, 'manifest.json'), `${JSON.stringify(manifest, null, 1)}\n`);
  // Remove clips no longer in the manifest.
  for (const f of fs.readdirSync(OUT)) if (f.endsWith('.mp3') && !lines.some((l) => l.file === f)) fs.rmSync(path.join(OUT, f));
  console.log(`${lines.length} lines · new Sarvam calls ${calls} (${chars} chars) · reused previews ${reused} · already there ${kept} · total ${(bytes / 1048576).toFixed(2)} MB`);
}
