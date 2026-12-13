// JSON file store in ./data. Small, dependency-free and atomic (write temp file, then rename).
// On first start (or after "Reset demo data") it is built from demo-data/seed.json.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const MAX_ACCESS_LOG = 5000;

// The clinic's "today" is always India time (CLINIC_TZ), whatever the server's own time zone is
// (Railway and most containers run in UTC; a laptop may be set to anything).
const CLINIC_TZ = process.env.CLINIC_TZ || 'Asia/Kolkata';
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: CLINIC_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
export function todayISO(d = new Date()) {
  return dayFmt.format(d); // en-CA formats as YYYY-MM-DD
}

export function createStore({ dataDir = config.dataDir, seedFile = config.seedFile } = {}) {
  const file = path.join(dataDir, 'store.json');
  let db = null;

  function buildFromSeed() {
    const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
    const patients = {};
    // pastPatients: on record from earlier visits but not in today's queue (found with Find patient).
    for (const p of [...seed.patients, ...(seed.pastPatients || [])]) {
      // "today" in the seed (e.g. a child weighed at reception) becomes the clinic's date at seed time.
      const vitals = (p.vitals || []).map((v) => (v.date === 'today' ? { ...v, date: todayISO() } : v));
      patients[p.id] = { consents: [], ...p, ...(p.vitals ? { vitals } : {}) };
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

  /**
   * A new clinic day: the queue shows today's date and starts again; an unconfirmed visit left open
   * from an earlier day is closed (kept under db.abandoned, never resumed), so no timer runs across days.
   */
  function rollDay() {
    const today = todayISO();
    if (!db || db.queue.date === today) return;
    db.queue.date = today;
    db.queue.status = Object.fromEntries(db.queue.order.map((id) => [id, 'waiting']));
    db.queue.current = null;
    for (const [id, s] of Object.entries(db.sessions)) {
      if (s.status === 'approved' || todayISO(new Date(s.startedAt)) === today) continue;
      (db.abandoned ||= []).push({ id, patientId: s.patientId, startedAt: s.startedAt, closedAt: new Date().toISOString(), lines: s.transcript?.length || 0 });
      delete db.sessions[id];
    }
    logAccess('new clinic day', null, today);
    save();
  }

  load();
  rollDay();

  return {
    get db() {
      rollDay();
      return db;
    },
    rollDay,
    load,
    reset,
    save,
    readPatient,
    write,
    logAccess,
    file,
  };
}
