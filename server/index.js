// Sanvaad Rx server: Express API + static frontend (no build step).
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { config, providerStatus, ROOT } from './config.js';
import { createStore } from './store.js';
import { buildHealthCard } from './healthcard.js';
import { parseDoctor, parsePatient } from './parser.js';
import { emptyDraft, applyActions, addComplaint, missingFields } from './draft.js';
import { checkSafety, canApprove } from './safety.js';
import { todayISO } from './store.js';
import { visitsRouter } from './visits.js';
import { setCustomVocabulary } from './drugs.js';
import { usageStatus, initUsage, limits } from './usage.js';
import { renderPrescription, renderCertificate, renderReferral, renderLabOrder } from './print.js';
import { prescriptionPdf, pdfFilename } from './pdf.js';
import { patientLink, qrSvg } from './qr.js';
import { setTtsVoices } from './providers/openai-tts.js';

export function createApp({ store = createStore() } = {}) {
  const app = express();
  initUsage(store);
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', true);
  app.use(express.json({ limit: '1mb' }));
  // No id is ever "__proto__", "constructor" or "prototype": answer 404 before any lookup.
  app.use((req, res, next) => {
    let path = req.path;
    try { path = decodeURIComponent(path); } catch {}
    if (/(?:^|\/)(?:__proto__|constructor|prototype)(?:\/|$)/.test(path)) return res.status(404).json({ error: 'not found' });
    next();
  });

  const api = express.Router();

  api.get('/health', (_req, res) => {
    res.json({ ok: true, ...providerStatus(), usage: usageStatus() });
  });

  // Doctor, clinic, templates list and today's queue (names and tokens only; no record reads).
  api.get('/state', (_req, res) => {
    const { db } = store;
    const queue = db.queue.order.map((id) => {
      const p = db.patients[id];
      return {
        id,
        token: db.queue.tokens[id],
        name: p?.name ?? 'Unknown',
        age: p?.age ?? null,
        sex: p?.sex ?? null,
        language: p?.language ?? 'en',
        isNew: Boolean(p?.isNew),
        hasDemo: Boolean(p?.demo),
        status: db.queue.status[id] || 'waiting',
        // Removing a patient with a record only hides them; without one it deletes them.
        hasRecord: Boolean(p?.visits?.length) || db.visits.some((v) => v.patientId === id),
      };
    });
    res.json({
      doctor: db.doctor,
      queue: { date: db.queue.date, current: db.queue.current, items: queue },
      templates: db.templates.map((t) => ({ id: t.id, name: t.name, trigger: t.trigger?.[0] || `${t.name} template` })),
      seededAt: db.seededAt,
    });
  });

  // Find patient: everyone on record (not just today's queue), by name, phone or token.
  // Returns names and summary fields only; opening a patient is what reads the record.
  api.get('/patients', (req, res) => {
    const { db } = store;
    const q = String(req.query.q || '').trim().toLowerCase().slice(0, 60);
    const digits = q.replace(/\D/g, '');
    if (store.logAccess('find patient', null, q)) store.save(); // names and phones of several patients
    const all = Object.values(db.patients).map((p) => {
      const last = (p.visits || []).map((v) => v.date).filter(Boolean).sort().pop() || null;
      return {
        id: p.id, name: p.name, age: p.age ?? null, sex: p.sex ?? null, language: p.language ?? 'en',
        phone: p.phone ?? null, lastVisit: last, token: db.queue.tokens[p.id] ?? null,
        inQueue: db.queue.order.includes(p.id), status: db.queue.status[p.id] || null,
      };
    });
    const hit = (x) => !q || x.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) || x.name.toLowerCase().includes(q)
      || (digits.length >= 3 && (x.phone || '').replace(/\D/g, '').includes(digits))
      || (digits && /^\d+$/.test(q) && String(x.token) === q);
    const out = all.filter(hit).sort((a, b) => Number(b.inQueue) - Number(a.inQueue) || a.name.localeCompare(b.name)).slice(0, 20);
    res.json({ patients: out, total: all.length });
  });

  api.get('/patients/:id', (req, res) => {
    const p = store.readPatient(req.params.id, 'read health card');
    if (!p) return res.status(404).json({ error: 'patient not found' });
    res.json({ patient: p, card: buildHealthCard(p), draft: emptyDraft(p) });
  });

  // Rule-based understanding of one utterance. Stateless: the client sends its current draft.
  // (Phase 5 adds the LLM path in front of this, with this as the fallback.)
  api.post('/parse', (req, res) => {
    const { patientId, speaker = 'doctor', text = '', mode = 'dictation' } = req.body || {};
    const p = store.db.patients[patientId];
    if (!p) return res.status(404).json({ error: 'patient not found' });
    if (typeof text !== 'string' || text.length > 4000) return res.status(400).json({ error: 'text must be a string under 4000 characters' });
    let draft = req.body.draft && typeof req.body.draft === 'object' ? req.body.draft : emptyDraft(p);
    let changes = [];
    let commands = [];
    let complaint = null;
    if (speaker === 'patient') {
      complaint = parsePatient(text);
      draft = addComplaint(draft, complaint);
      changes = [{ kind: 'complaint', text: complaint.summaryEn || complaint.original }];
    } else {
      const r = applyActions(draft, parseDoctor(text, { templates: store.db.templates }), {
        patient: p, templates: store.db.templates, today: todayISO(), mode: mode === 'edit' ? 'edit' : 'dictation',
      });
      ({ draft, changes, commands } = r);
    }
    store.logAccess('consultation update', p.id, speaker);
    const flags = checkSafety(draft, p);
    res.json({ draft, changes, commands, complaint, flags, canApprove: canApprove(flags), missing: Object.fromEntries(draft.medicines.map((m) => [m.id, missingFields(m)])) });
  });

  // Re-run safety on an edited draft (e.g. after an override with a reason).
  api.post('/safety', (req, res) => {
    const { patientId, draft } = req.body || {};
    const p = store.db.patients[patientId];
    if (!p || !draft) return res.status(400).json({ error: 'patientId and draft required' });
    const flags = checkSafety(draft, p);
    res.json({ flags, canApprove: canApprove(flags), missing: Object.fromEntries(draft.medicines.map((m) => [m.id, missingFields(m)])) });
  });

  // Open a patient for consultation: marks them "in consultation" in the queue.
  api.post('/queue/:id/open', (req, res) => {
    const id = req.params.id;
    if (!store.db.patients[id]) return res.status(404).json({ error: 'patient not found' });
    store.write('open consultation', id, (db) => {
      if (db.queue.current && db.queue.status[db.queue.current] === 'in_consultation' && db.queue.current !== id) {
        db.queue.status[db.queue.current] = 'waiting';
      }
      if (db.queue.status[id] !== 'done') db.queue.status[id] = 'in_consultation';
      db.queue.current = id;
    });
    res.json({ ok: true, current: id });
  });

  api.get('/patients/:id/export', (req, res) => {
    const p = store.readPatient(req.params.id, 'export record');
    if (!p) return res.status(404).json({ error: 'patient not found' });
    const visits = store.db.visits.filter((v) => v.patientId === p.id);
    const documents = store.db.documents.filter((d) => d.patientId === p.id);
    res.setHeader('Content-Disposition', `attachment; filename="${p.id}-record.json"`);
    res.json({ exportedAt: new Date().toISOString(), patient: p, visits, documents });
  });

  api.get('/access-log', (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 200, 1000);
    const names = Object.fromEntries(Object.values(store.db.patients).map((p) => [p.id, p.name]));
    const entries = store.db.accessLog.slice(-limit).reverse().map((e) => ({ ...e, patientName: names[e.patientId] || null }));
    res.json({ total: store.db.accessLog.length, entries });
  });

  // A public demo link can be reset by anyone: at most once a minute (RESET_COOLDOWN_SEC, 0 = off).
  let lastResetAt = 0;
  api.post('/reset', (_req, res) => {
    const cooldownMs = Math.max(0, Number(process.env.RESET_COOLDOWN_SEC ?? 60)) * 1000;
    const last = Math.max(lastResetAt, Date.parse(store.db.lastResetAt || '') || 0); // saved: holds across restarts
    const waitMs = last + cooldownMs - Date.now();
    if (waitMs > 0) {
      const s = Math.ceil(waitMs / 1000);
      res.set('Retry-After', String(s));
      return res.status(429).json({ error: `Demo data was reset less than a minute ago. Try again in ${s} s.`, retryAfter: s });
    }
    lastResetAt = Date.now();
    store.reset();
    store.db.lastResetAt = new Date(lastResetAt).toISOString();
    setCustomVocabulary(store.db.vocabulary || []);
    setTtsVoices(store.db.settings?.ttsVoices || {});
    store.logAccess('reset demo data');
    store.save();
    res.json({ ok: true, seededAt: store.db.seededAt });
  });

  // QR code to the patient's own page, shown after the doctor confirms (scan with the patient's phone).
  api.get('/visits/:visitId/qr.svg', (req, res) => {
    const s = store.db.sessions[req.params.visitId];
    if (!s) return res.status(404).json({ error: 'visit not found' });
    if (!s.confirmedAt) return res.status(403).json({ error: 'Confirm the prescription first.' });
    const link = patientLink(req, s.id);
    res.set('Cache-Control', 'no-store').set('X-Patient-Link', link).type('image/svg+xml').send(qrSvg(link, { px: Number(req.query.px) > 0 ? Math.min(600, Number(req.query.px)) : 180, title: `Patient page: ${link}` }));
  });

  api.use(visitsRouter(store));

  api.use((_req, res) => res.status(404).json({ error: 'not found' }));

  app.use('/api', api);

  // ---- A4 print views (prescription and documents), draft or approved ----
  const printCtx = (req, res) => {
    const session = store.db.sessions[req.params.visitId];
    if (!session) {
      sendMessagePage(res, 404, 'Visit not found', 'This visit is not in the records (the demo data may have been reset). Open the patient again from the queue and retry.');
      return null;
    }
    // Nothing prints or downloads until the doctor has confirmed the final card.
    if (!session.confirmedAt) {
      sendMessagePage(res, 403, 'Not confirmed yet', 'Confirm the visit first: say “theek hai” on the confirmation card, or tap Confirm.');
      return null;
    }
    const patient = store.db.patients[session.patientId];
    // The clinic's local date (an ISO timestamp's first 10 characters are the UTC date).
    const date = todayISO(session.approvedAt ? new Date(session.approvedAt) : new Date());
    const lang = ['mr', 'hi', 'en'].includes(patient.language) ? patient.language : 'en';
    // While an amendment is in progress, print the last confirmed version.
    const pub = session.amending && session.versions?.length ? { ...session, draft: session.versions.at(-1).draft, status: 'approved' } : session;
    return { session: pub, patient, doctor: store.db.doctor, date, lang, link: patientLink(req, session.id) };
  };
  app.get('/print/visit/:visitId/rx.pdf', async (req, res) => {
    const c = printCtx(req, res);
    if (!c) return;
    const pdf = await prescriptionPdf(c);
    store.logAccess('download prescription PDF', c.patient.id);
    store.save();
    res.setHeader('Content-Disposition', `${req.query.inline ? 'inline' : 'attachment'}; filename="${pdfFilename(c.patient, c.date)}"`);
    res.type('application/pdf').send(pdf);
  });
  app.get('/print/visit/:visitId/rx', (req, res) => {
    const c = printCtx(req, res);
    if (!c) return;
    store.logAccess('print prescription', c.patient.id);
    store.save();
    res.type('html').send(renderPrescription(c));
  });
  app.get('/print/visit/:visitId/doc/:index', (req, res) => {
    const c = printCtx(req, res);
    if (!c) return;
    const doc = c.session.draft.documents[Number(req.params.index)];
    if (!doc) return sendMessagePage(res, 404, 'Document not found', 'This visit has no such document. Print it again from the draft.');
    store.logAccess(`print ${doc.kind.replace(/_/g, ' ')}`, c.patient.id);
    store.save();
    if (doc.kind === 'medical_certificate' || doc.kind === 'fitness_certificate') return res.type('html').send(renderCertificate({ ...c, doc }));
    if (doc.kind === 'referral') return res.type('html').send(renderReferral({ ...c, doc }));
    sendMessagePage(res, 404, 'Unknown document type', 'This document cannot be printed.');
  });
  app.get('/print/visit/:visitId/lab', (req, res) => {
    const c = printCtx(req, res);
    if (!c) return;
    if (!c.session.draft.tests.length) return sendMessagePage(res, 404, 'No tests ordered', 'This visit has no lab tests, so there is no lab order to print.');
    store.logAccess('print lab order', c.patient.id);
    store.save();
    res.type('html').send(renderLabOrder(c));
  });
  // Product page (public/about/): served at /about and /about/ alike (no redirect). No CSP is set
  // anywhere, so its Google Fonts load as they are.
  app.get(['/about', '/about/'], (_req, res) => res.sendFile(path.join(ROOT, 'public', 'about', 'index.html')));
  app.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'] }));
  // Installable patient page: its own manifest, so the home-screen icon opens this patient's page.
  app.get(/^\/p\/([\w-]+)\/manifest\.webmanifest$/, (req, res) => {
    const id = req.params[0];
    res.type('application/manifest+json').send(JSON.stringify({
      name: 'My medicines · Sanvaad Rx', short_name: 'My medicines', start_url: `/p/${id}`, scope: `/p/${id}`, display: 'standalone',
      background_color: '#f7faf9', theme_color: '#0f766e',
      icons: [192, 512].flatMap((n) => [{ src: `/icons/icon-any-${n}.png`, sizes: `${n}x${n}`, type: 'image/png', purpose: 'any' }, { src: `/icons/icon-maskable-${n}.png`, sizes: `${n}x${n}`, type: 'image/png', purpose: 'maskable' }]),
    }));
  });
  // Patient view deep link: /p/<visitId>.
  app.get(/^\/p\/[\w-]+$/, (_req, res) => res.sendFile(path.join(ROOT, 'public', 'patient.html')));
  app.use((_req, res) => sendMessagePage(res, 404, 'Page not found', 'There is nothing at this address. <a href="/">Go to the workspace</a>.', { html: true }));

  // Never leak internals (or anything from env) in error responses.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    console.error('[error]', err?.message || err);
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'request too large' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON' });
    // A malformed id in the URL ("%E0%A4") or a bad body shape is the caller's mistake, not a crash.
    if (err instanceof URIError || err?.status === 400) return res.status(400).json({ error: 'bad request' });
    if (err instanceof TypeError && req.path.startsWith('/api') && req.method !== 'GET') return res.status(400).json({ error: 'bad request: unexpected shape' });
    if (req.path.startsWith('/api')) return res.status(500).json({ error: 'internal error' });
    sendMessagePage(res, 500, 'Something went wrong', 'The server hit an error. Go back and try again; nothing was printed or sent.');
  });

  return { app, store };
}

const escHtml = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** One plain, consistent page for non-API errors (print views, unknown pages). */
function sendMessagePage(res, status, title, body, { html = false } = {}) {
  res.status(status).type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escHtml(title)} · Sanvaad Rx</title>
<body style="font-family:system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1.2rem;color:#1c2b2a;line-height:1.5">
<p style="color:#0f766e;font-weight:700;margin:0 0 .4rem">Sanvaad Rx</p><h1 style="font-size:1.4rem;margin:0 0 .6rem">${escHtml(title)}</h1><p>${html ? body : escHtml(body)}</p></body></html>`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.join(ROOT, 'server', 'index.js');
if (isMain) {
  // Fail early and clearly if the data folder (a Docker or Railway volume) is not writable.
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    const probe = path.join(config.dataDir, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe);
  } catch (e) {
    console.error(`Cannot write to DATA_DIR ${config.dataDir} (${e.code || e.message}). Patient records live there.`);
    console.error('On Railway with a volume, set the service variable RAILWAY_RUN_UID=0 (volumes are owned by root; this image runs as the "node" user). Elsewhere, make the folder writable or point DATA_DIR at one that is.');
    process.exit(1);
  }
  const { app } = createApp();
  const server = app.listen(config.port, () => {
    const s = providerStatus();
    console.log(`Sanvaad Rx running at ${config.publicUrl || `http://localhost:${config.port}`} (port ${config.port}, data in ${config.dataDir})`);
    console.log(
      `Providers: voice=${s.providers.voice} understanding=${s.providers.understanding} tts=${s.providers.tts} (OPENAI_API_KEY ${s.keys.OPENAI_API_KEY})`,
    );
    const lim = limits();
    console.log(`Daily caps: STT ${lim.stt || 'none'}, TTS ${lim.tts || 'none'}, understanding ${lim.llm || 'none'}. TZ=${process.env.TZ || 'system'}`);
  });
  // Redeploys (Railway, docker stop) send SIGTERM: stop taking requests, then exit.
  // Every write is already saved atomically, so nothing is lost.
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => {
      console.log(`${sig}: shutting down`);
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 3000).unref();
    });
  }
  // Warm up OpenAI understanding: the first request with a new JSON schema is slow (over 4 s here),
  // so pay that once at start-up instead of on the doctor's first line.
  if (providerStatus().providers.understanding === 'openai') {
    import('./providers/openai-llm.js').then(({ extractMedicines }) =>
      extractMedicines({ transcript: 'Paracetamol 650 teen baar paanch din', draft: { medicines: [], focusMedId: null }, timeoutMs: 15000 })
        .then((r) => console.log(`Understanding warm-up done (${r.ms} ms, ${r.model}).`))
        .catch((e) => console.warn(`Understanding warm-up failed: ${e.message} (the rules parser will be used until OpenAI answers).`)));
  }
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${config.port} is already in use (another Sanvaad Rx or app is running). Stop it, or start with PORT=<other port> npm start.`);
      process.exit(1);
    }
    throw err;
  });
}
