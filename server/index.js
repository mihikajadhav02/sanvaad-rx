// Sanvaad Rx server: Express API + static frontend (no build step).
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
import { usageStatus, initUsage } from './usage.js';
import { renderPrescription, renderCertificate, renderReferral, renderLabOrder } from './print.js';
import { prescriptionPdf, pdfFilename } from './pdf.js';

export function createApp({ store = createStore() } = {}) {
  const app = express();
  initUsage(store);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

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
      };
    });
    res.json({
      doctor: db.doctor,
      queue: { date: db.queue.date, current: db.queue.current, items: queue },
      templates: db.templates.map((t) => ({ id: t.id, name: t.name, trigger: t.trigger?.[0] || `${t.name} template` })),
      seededAt: db.seededAt,
    });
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

  api.post('/reset', (_req, res) => {
    store.reset();
    setCustomVocabulary(store.db.vocabulary || []);
    store.logAccess('reset demo data');
    store.save();
    res.json({ ok: true, seededAt: store.db.seededAt });
  });

  api.use(visitsRouter(store));

  api.use((_req, res) => res.status(404).json({ error: 'not found' }));

  app.use('/api', api);

  // ---- A4 print views (prescription and documents), draft or approved ----
  const printCtx = (req, res) => {
    const session = store.db.sessions[req.params.visitId];
    if (!session) {
      res.status(404).type('text/plain').send('Visit not found. Open the patient again and retry.');
      return null;
    }
    // Nothing prints or downloads until the doctor has confirmed the final card.
    if (!session.confirmedAt) {
      res.status(403).type('html').send('<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;padding:2rem"><h2>Not confirmed yet</h2><p>Confirm the prescription first: say “theek hai” on the confirmation card, or tap Confirm.</p></body>');
      return null;
    }
    const patient = store.db.patients[session.patientId];
    const date = (session.approvedAt || new Date().toISOString()).slice(0, 10);
    return { session, patient, doctor: store.db.doctor, date };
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
    if (!doc) return res.status(404).type('text/plain').send('Document not found.');
    store.logAccess(`print ${doc.kind.replace(/_/g, ' ')}`, c.patient.id);
    store.save();
    if (doc.kind === 'medical_certificate' || doc.kind === 'fitness_certificate') return res.type('html').send(renderCertificate({ ...c, doc }));
    if (doc.kind === 'referral') return res.type('html').send(renderReferral({ ...c, doc }));
    res.status(404).type('text/plain').send('Unknown document type.');
  });
  app.get('/print/visit/:visitId/lab', (req, res) => {
    const c = printCtx(req, res);
    if (!c) return;
    if (!c.session.draft.tests.length) return res.status(404).type('text/plain').send('No tests ordered in this visit.');
    store.logAccess('print lab order', c.patient.id);
    store.save();
    res.type('html').send(renderLabOrder(c));
  });
  app.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'] }));
  // Patient view deep link (Phase 4) and any other client route fall back to the SPA shell.
  app.get(/^\/p\/[\w-]+$/, (_req, res) => res.sendFile(path.join(ROOT, 'public', 'patient.html')));

  // Never leak internals (or anything from env) in error responses.
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    console.error('[error]', err?.message || err);
    res.status(500).json({ error: 'internal error' });
  });

  return { app, store };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.join(ROOT, 'server', 'index.js');
if (isMain) {
  const { app } = createApp();
  const server = app.listen(config.port, () => {
    const s = providerStatus();
    console.log(`Sanvaad Rx running at http://localhost:${config.port}`);
    console.log(
      `Providers: voice=${s.providers.voice} understanding=${s.providers.understanding} tts=${s.providers.tts} (OPENAI_API_KEY ${s.keys.OPENAI_API_KEY})`,
    );
  });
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
