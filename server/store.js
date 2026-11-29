// JSON file store in ./data. Small, dependency-free and atomic (write temp file, then rename).
// On first start (or after "Reset demo data") it is built from demo-data/seed.json.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const MAX_ACCESS_LOG = 5000;

export function todayISO(d = new Date()) {
  // Local date, not UTC, so the clinic's "today" is right in IST.
  const tz = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - tz).toISOString().slice(0, 10);
}

export function createStore({ dataDir = config.dataDir, seedFile = config.seedFile } = {}) {
  const file = path.join(dataDir, 'store.json');
  let db = null;

  function buildFromSeed() {
    const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
    const patients = {};
    for (const p of seed.patients) {
      patients[p.id] = { consents: [], ...p };
    }
    const tokens = { ...seed.queue.tokens };
    return {
      version: 1,
      seededAt: new Date().toISOString(),
      doctor: seed.doctor,
      templates: seed.templates,
      pharmacies: seed.pharmacies,
      patients,
      queue: {
        date: seed.queue.date === 'today' ? todayISO() : seed.queue.date,
        order: [...seed.queue.order],
        tokens,
        status: Object.fromEntries(seed.queue.order.map((id) => [id, 'waiting'])),
        current: null,
        nextToken: Math.max(0, ...Object.values(tokens)) + 1,
      },
      visits: [], // approved visits
      sessions: {}, // in-progress visits by id (survive a page refresh)
      documents: [],
      orders: [],
      accessLog: [],
      metrics: { latency: [] },
    };
  }

  function save() {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, file);
  }

  function load() {
    if (fs.existsSync(file)) {
      try {
        db = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (db && db.patients && db.queue) {
          db.sessions ||= {};
          db.metrics ||= { latency: [] };
          db.visits ||= [];
          return db;
        }
      } catch {
        // Corrupt store: keep a copy for inspection and rebuild from seed.
        fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`);
      }
    }
    db = buildFromSeed();
    save();
    return db;
  }

  function reset() {
    db = buildFromSeed();
    save();
    return db;
  }

  function logAccess(action, patientId = null, detail = '') {
    db.accessLog.push({ time: new Date().toISOString(), action, patientId, detail });
    if (db.accessLog.length > MAX_ACCESS_LOG) db.accessLog.splice(0, db.accessLog.length - MAX_ACCESS_LOG);
  }

  /** Read a patient and record the read in the access log. */
  function readPatient(id, action = 'read') {
    const p = db.patients[id];
    if (!p) return null;
    logAccess(action, id);
    save();
    return p;
  }

  /** Mutate the store, log the write and persist. */
  function write(action, patientId, fn, detail = '') {
    const result = fn(db);
    logAccess(action, patientId, detail);
    save();
    return result;
  }

  load();

  return {
    get db() {
      return db;
    },
    load,
    reset,
    save,
    readPatient,
    write,
    logAccess,
    file,
  };
}
