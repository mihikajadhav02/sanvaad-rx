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

  /**
   * Tables keyed by an id from a URL are plain lookup tables with no prototype: "__proto__" or
   * "constructor" is then just a missing key, never Object.prototype (which once made every patient
   * "pregnant" through POST /api/patients/__proto__/pregnancy).
   */
  function harden(d) {
    const bare = (o) => Object.assign(Object.create(null), o || {});
    d.patients = bare(d.patients);
    d.sessions = bare(d.sessions);
    if (d.queue) {
      d.queue.status = bare(d.queue.status);
      d.queue.tokens = bare(d.queue.tokens);
      if (Array.isArray(d.queue.order)) d.queue.order = d.queue.order.filter((id) => typeof id === 'string' && d.patients[id]);
    }
    return d;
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
          return harden(db);
        }
      } catch {
        // Corrupt store: keep a copy for inspection and rebuild from seed.
        fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`);
      }
    }
    db = harden(buildFromSeed());
    save();
    return db;
  }

  /**
   * Demo data back to the seed. What is not demo data survives: today's paid-call counters (else a
   * reset would lift the daily caps), the access log (an audit trail is never wiped by a button) and
   * when the last reset was (the cooldown must hold across restarts).
   */
  function reset() {
    const keep = { usage: db?.usage, accessLog: db?.accessLog || [], lastResetAt: db?.lastResetAt || null };
    db = harden(buildFromSeed());
    if (keep.usage) db.usage = keep.usage;
    db.accessLog = keep.accessLog;
    db.lastResetAt = keep.lastResetAt;
    save();
    return db;
  }

  /** Returns false when the same entry was logged under a minute ago (pages that check every 15 s). */
  function logAccess(action, patientId = null, detail = '') {
    const last = db.accessLog.at(-1);
    if (last && last.action === action && last.patientId === patientId && last.detail === detail && Date.now() - Date.parse(last.time) < 60000) return false;
    db.accessLog.push({ time: new Date().toISOString(), action, patientId, detail });
    if (db.accessLog.length > MAX_ACCESS_LOG) db.accessLog.splice(0, db.accessLog.length - MAX_ACCESS_LOG);
    return true;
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
  /**
   * An unfinished visit is being closed (new day, removed from the list, a fresh sample). A confirmed
   * prescription that is only being amended is never deleted: the amendment is dropped and the last
   * confirmed version stays (its QR, patient page and PDF keep working). Returns true if it may be deleted.
   */
  function dropUnfinished(s, why) {
    if (!(s.versions?.length || s.confirmedAt)) return true;
    s.draft = structuredClone(s.versions?.at(-1)?.draft || s.draft);
    s.status = 'approved';
    delete s.amending;
    s.history = [];
    logAccess(`amendment discarded (${why})`, s.patientId);
    return false;
  }

  function rollDay() {
    const today = todayISO();
    if (!db || db.queue.date === today) return;
    db.queue.date = today;
    db.queue.status = Object.fromEntries(db.queue.order.map((id) => [id, 'waiting']));
    db.queue.current = null;
    for (const [id, s] of Object.entries(db.sessions)) {
      if (s.status === 'approved' || todayISO(new Date(s.startedAt)) === today) continue;
      if (!dropUnfinished(s, 'new day')) continue;
      (db.abandoned ||= []).push({ id, patientId: s.patientId, startedAt: s.startedAt, closedAt: new Date().toISOString(), lines: s.transcript?.length || 0 });
      delete db.sessions[id];
    }
    logAccess('new clinic day', null, today);
    save();
  }

  load();
  rollDay();

  return {
    dropUnfinished,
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
