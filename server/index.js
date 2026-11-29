// Sanvaad Rx server: Express API + static frontend (no build step).
import path from 'node:path';
import express from 'express';
import { config, providerStatus, ROOT } from './config.js';
import { createStore } from './store.js';
import { buildHealthCard } from './healthcard.js';

export function createApp({ store = createStore() } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  const api = express.Router();

  api.get('/health', (_req, res) => {
    res.json({ ok: true, ...providerStatus() });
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
        status: db.queue.status[id] || 'waiting',
      };
    });
    res.json({
      doctor: db.doctor,
      queue: { date: db.queue.date, current: db.queue.current, items: queue },
      templates: db.templates.map((t) => ({ id: t.id, name: t.name })),
      seededAt: db.seededAt,
    });
  });

  api.get('/patients/:id', (req, res) => {
    const p = store.readPatient(req.params.id, 'read health card');
    if (!p) return res.status(404).json({ error: 'patient not found' });
    res.json({ patient: p, card: buildHealthCard(p) });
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
    store.logAccess('reset demo data');
    store.save();
    res.json({ ok: true, seededAt: store.db.seededAt });
  });

  api.use((_req, res) => res.status(404).json({ error: 'not found' }));

  app.use('/api', api);
  app.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'] }));
  // Patient view deep link (Phase 4) and any other client route fall back to the SPA shell.
  app.get(/^\/p\/[\w-]+$/, (_req, res) => res.sendFile(path.join(ROOT, 'public', 'index.html')));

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
  app.listen(config.port, () => {
    const s = providerStatus();
    console.log(`Sanvaad Rx running at http://localhost:${config.port}`);
    console.log(
      `Providers: voice=${s.providers.voice} understanding=${s.providers.understanding} tts=${s.providers.tts} (OPENAI_API_KEY ${s.keys.OPENAI_API_KEY})`,
    );
  });
}
