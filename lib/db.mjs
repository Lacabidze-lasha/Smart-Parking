// SQLite layer: schema, seed data (39 spaces, actors, tariffs, history) and helpers.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(__dirname, '..');
const DB_PATH = process.env.DB_PATH || resolve(ROOT, 'data', 'parking.db');
mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const get = (sql, ...p) => db.prepare(sql).get(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);
export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
}

/* ------------------------------------------------------------------ clock */
export function now() {
  const row = get(`SELECT value FROM config WHERE key='clock_shift_ms'`);
  return Date.now() + Number(row?.value || 0);
}
export function setClockShift(ms) {
  run(`INSERT INTO config(key,value) VALUES('clock_shift_ms',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, String(ms));
  audit(null, 'Administrator', 'CLOCK_SHIFT', 'config', 'clock', { shiftMs: ms });
}
export const shiftClock = (deltaMs) => setClockShift(Number(get(`SELECT value FROM config WHERE key='clock_shift_ms'`)?.value || 0) + deltaMs);
export const resetClock = () => { run(`DELETE FROM config WHERE key='clock_shift_ms'`); };
export const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;

export function config(key, fallback) {
  const r = get(`SELECT value FROM config WHERE key=?`, key);
  return r ? r.value : fallback;
}
export const configNum = (key, fallback) => Number(config(key, fallback));
export function setConfig(key, value) {
  run(`INSERT INTO config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, String(value));
}

/* ----------------------------------------------------------------- schema */
db.exec(`
CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, pass_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('STUDENT','STAFF','PROFESSOR','GUEST','ORGANIZER','ADMIN')),
  category TEXT NOT NULL, accessible_permit INTEGER DEFAULT 0,
  unpaid_balance_tetri INTEGER DEFAULT 0, created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS invitations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL, email TEXT, user_id INTEGER,
  created_by INTEGER, event_id INTEGER, valid_from INTEGER, valid_to INTEGER,
  max_spaces INTEGER DEFAULT 1, status TEXT DEFAULT 'ACTIVE', created_at INTEGER NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS vehicles (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
  plate TEXT NOT NULL, normalized_plate TEXT NOT NULL, make TEXT, model TEXT, color TEXT,
  vehicle_type TEXT NOT NULL CHECK(vehicle_type IN ('petrol','diesel','hybrid','electric')),
  is_ev INTEGER DEFAULT 0, accessible_permit INTEGER DEFAULT 0,
  verified INTEGER DEFAULT 1, created_at INTEGER NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_vehicles_plate ON vehicles(normalized_plate);

CREATE TABLE IF NOT EXISTS spaces (
  id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('GENERAL','EV','ACCESSIBLE')),
  zone TEXT NOT NULL, x REAL NOT NULL, y REAL NOT NULL,
  base_status TEXT DEFAULT 'AVAILABLE',
  charger_status TEXT DEFAULT 'NONE',
  vip_until INTEGER, vip_reservation_id INTEGER, vip_note TEXT,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL,
  user_id INTEGER NOT NULL, vehicle_id INTEGER NOT NULL, space_id INTEGER NOT NULL,
  arrival_ts INTEGER NOT NULL, departure_ts INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('PENDING','CONFIRMED','CHECKED_IN','COMPLETED','CANCELLED','EXPIRED','NO_SHOW','REJECTED')),
  category TEXT NOT NULL, source TEXT DEFAULT 'WEB',
  quoted_total INTEGER NOT NULL, quote_json TEXT, tariff_snapshot TEXT,
  access_token TEXT, qr_token TEXT, notes TEXT,
  created_at INTEGER NOT NULL, checked_in_at INTEGER, closed_at INTEGER,
  extension_count INTEGER DEFAULT 0, event_id INTEGER,
  FOREIGN KEY(user_id) REFERENCES users(id), FOREIGN KEY(vehicle_id) REFERENCES vehicles(id),
  FOREIGN KEY(space_id) REFERENCES spaces(id)
);
CREATE INDEX IF NOT EXISTS idx_res_space_time ON reservations(space_id, arrival_ts, departure_ts);
CREATE INDEX IF NOT EXISTS idx_res_user ON reservations(user_id);
CREATE INDEX IF NOT EXISTS idx_res_vehicle ON reservations(vehicle_id);

CREATE TABLE IF NOT EXISTS extensions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, reservation_id INTEGER NOT NULL,
  old_departure INTEGER, new_departure INTEGER, delta_tetri INTEGER, quote_json TEXT,
  status TEXT DEFAULT 'APPROVED', reason TEXT, created_at INTEGER NOT NULL,
  FOREIGN KEY(reservation_id) REFERENCES reservations(id)
);

CREATE TABLE IF NOT EXISTS parking_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, reservation_id INTEGER NOT NULL,
  vehicle_id INTEGER, space_id INTEGER NOT NULL, entry_ts INTEGER NOT NULL, exit_ts INTEGER,
  planned_departure INTEGER, status TEXT DEFAULT 'ACTIVE',
  entry_method TEXT DEFAULT 'ANPR', entry_confidence REAL, gate_token TEXT,
  amount_due INTEGER DEFAULT 0, amount_paid INTEGER DEFAULT 0,
  payment_status TEXT DEFAULT 'PENDING', tariff_snapshot TEXT, price_json TEXT,
  overstay INTEGER DEFAULT 0, override_by INTEGER, override_reason TEXT,
  FOREIGN KEY(reservation_id) REFERENCES reservations(id), FOREIGN KEY(space_id) REFERENCES spaces(id)
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER, reservation_id INTEGER,
  amount_tetri INTEGER NOT NULL, method TEXT DEFAULT 'SIMULATED_CARD',
  status TEXT NOT NULL CHECK(status IN ('PAID_SIMULATED','FAILED','UNPAID')),
  reference TEXT, created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tariffs (
  category TEXT PRIMARY KEY, label TEXT, hourly_rate_tetri INTEGER NOT NULL, active INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS tariff_periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, start_min INTEGER NOT NULL, end_min INTEGER NOT NULL,
  multiplier_bp INTEGER NOT NULL, active INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS demand_bands (
  id INTEGER PRIMARY KEY AUTOINCREMENT, min_pct INTEGER, max_pct INTEGER, multiplier_bp INTEGER NOT NULL, label TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, organizer_id INTEGER,
  starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL,
  attendees INTEGER DEFAULT 0, expected_vehicles INTEGER DEFAULT 0, vip_required INTEGER DEFAULT 0,
  status TEXT DEFAULT 'PLANNED', notes TEXT, created_at INTEGER NOT NULL,
  FOREIGN KEY(organizer_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS event_guests (
  id INTEGER PRIMARY KEY AUTOINCREMENT, event_id INTEGER NOT NULL, name TEXT, plate TEXT,
  invite_code TEXT, reservation_id INTEGER, status TEXT DEFAULT 'INVITED',
  FOREIGN KEY(event_id) REFERENCES events(id)
);

CREATE TABLE IF NOT EXISTS waitlist (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, vehicle_id INTEGER NOT NULL,
  requested_from INTEGER NOT NULL, requested_to INTEGER NOT NULL, category TEXT NOT NULL,
  kind_pref TEXT, priority_score REAL DEFAULT 0, status TEXT DEFAULT 'WAITING',
  offered_reservation_id INTEGER, offer_expires_at INTEGER, created_at INTEGER NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS gate_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, direction TEXT, plate TEXT, decision TEXT,
  reason TEXT, reservation_id INTEGER, session_id INTEGER, override INTEGER DEFAULT 0,
  actor_id INTEGER, created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS camera_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT DEFAULT 'UPLOAD', plate_text TEXT,
  confidence REAL, secondary_required INTEGER DEFAULT 0, decision TEXT, reason TEXT,
  reservation_id INTEGER, session_id INTEGER, image_ref TEXT, model TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_predictions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, payload_json TEXT, confidence REAL, created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id INTEGER, actor_name TEXT, action TEXT NOT NULL,
  entity TEXT, entity_id TEXT, detail_json TEXT, created_at INTEGER NOT NULL
);

-- simulated historical data used to train the ML models
CREATE TABLE IF NOT EXISTS hist_demand (
  id INTEGER PRIMARY KEY AUTOINCREMENT, day_index INTEGER, dow INTEGER, hour INTEGER,
  occupancy REAL, arrivals INTEGER, departures INTEGER, is_event INTEGER, is_semester INTEGER, category_mix TEXT
);
CREATE TABLE IF NOT EXISTS hist_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT, day_index INTEGER, dow INTEGER, arrival_hour INTEGER, arrival_minute INTEGER,
  category TEXT, duration_min INTEGER, no_show INTEGER, is_event INTEGER, is_semester INTEGER,
  hours_to_lecture REAL, lead_time_h INTEGER, past_no_shows INTEGER, prev_duration INTEGER
);
`);

/* ------------------------------------------------------------------ audit */
/**
 * Audit log. Two call shapes are accepted:
 *   audit(user, 'ACTION', 'entity', entityId, detail)              — actor is a user row
 *   audit(null, 'system', 'ACTION', 'entity', entityId, detail)    — explicit actor name
 */
export function audit(actor, a, b, c, d, e) {
  let actorName, action, entity, entityId, detail;
  if (e !== undefined) { actorName = a; action = b; entity = c; entityId = d; detail = e; }
  else { actorName = actor?.name ?? a; action = a; entity = b; entityId = c; detail = d; }
  try {
    run(`INSERT INTO audit_logs(actor_id,actor_name,action,entity,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?,?)`,
      actor?.id ?? null, actorName ?? 'system', action, entity ?? null,
      entityId == null ? null : String(entityId), JSON.stringify(detail ?? {}), Date.now());
  } catch (err2) { console.error('audit failed', err2.message); }
}

/* ------------------------------------------------------------- password */
export const hashPass = (pw, salt = 'cu-parking') => createHash('sha256').update(`${salt}:${pw}`).digest('hex');
export const token = (n = 18) => randomBytes(n).toString('base64url');

/* ------------------------------------------------------------------- seed */
const normPlate = (p) => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export function seed() {
  if (get(`SELECT COUNT(*) AS c FROM users`).c > 0) return false;
  const t0 = now();
  db.exec('BEGIN');
  try {
    const pw = hashPass('demo1234');
    const insUser = (name, email, role, category, permit = 0) =>
      run(`INSERT INTO users(name,email,pass_hash,role,category,accessible_permit,created_at) VALUES(?,?,?,?,?,?,?)`,
        name, email, pw, role, category, permit, t0).lastInsertRowid;

    const admin = insUser('Nino Kvaratskhelia', 'admin@cu.edu.ge', 'ADMIN', 'admin');
    insUser('Zurab Lomidze', 'security@cu.edu.ge', 'ADMIN', 'security');
    const organizer = insUser('Tamar Gachechiladze', 'organizer@cu.edu.ge', 'ORGANIZER', 'organizer');
    insUser('Prof. Davit Kavtaradze', 'prof.kavtaradze@cu.edu.ge', 'PROFESSOR', 'professor');
    insUser('Ana Tsiklauri', 'staff.tsiklauri@cu.edu.ge', 'STAFF', 'staff');
    const s1 = insUser('Nino Beridze', 'student.nino@cu.edu.ge', 'STUDENT', 'student');
    const s2 = insUser('Luka Maisuradze', 'student.luka@cu.edu.ge', 'STUDENT', 'student');
    const s3 = insUser('Mariam Kapanadze', 'student.mariam@cu.edu.ge', 'STUDENT', 'student', 1);
    const guest = insUser('Giorgi Abashidze', 'guest.giorgi@cu.edu.ge', 'GUEST', 'guest');
    for (let i = 4; i <= 10; i++) insUser(`Student ${i} Demo`, `student${i}@cu.edu.ge`, 'STUDENT', 'student');

    const insVeh = (uid, plate, type, opts = {}) => run(
      `INSERT INTO vehicles(user_id,plate,normalized_plate,make,model,color,vehicle_type,is_ev,accessible_permit,verified,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      uid, plate, normPlate(plate), opts.make || null, opts.model || null, opts.color || null, type,
      type === 'electric' ? 1 : 0, opts.permit ? 1 : 0, 1, t0).lastInsertRowid;

    insVeh(admin, 'AD-001-AD', 'petrol', { make: 'Toyota', model: 'Corolla' });
    insVeh(s1, 'AA-123-BB', 'petrol', { make: 'Honda', model: 'Civic', color: 'Silver' });
    insVeh(s1, 'EV-770-EV', 'electric', { make: 'Nissan', model: 'Leaf', color: 'Blue' });
    insVeh(s2, 'BB-456-CC', 'petrol', { make: 'Mazda', model: '3' });
    insVeh(s3, 'CC-789-DD', 'hybrid', { make: 'Toyota', model: 'Prius', permit: true });
    insVeh(guest, 'DD-321-EE', 'diesel', { make: 'Ford', model: 'Focus' });
    for (let i = 4; i <= 10; i++) insVeh(get(`SELECT id FROM users WHERE email=?`, `student${i}@cu.edu.ge`).id, `S${String.fromCharCode(64 + i)}-5${String(i).padStart(2, '0')}-CU`, 'petrol');
    insVeh(organizer, 'OR-700-OR', 'petrol', { make: 'VW', model: 'Passat' });
    const pool = run(`INSERT INTO users(name,email,pass_hash,role,category,accessible_permit,created_at) VALUES('Event Guest Pool','events@cu.edu.ge',?,'ORGANIZER','guest',0,?)`, pw, t0).lastInsertRowid;
    run(`INSERT INTO vehicles(user_id,plate,normalized_plate,make,model,color,vehicle_type,is_ev,accessible_permit,verified,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      pool, 'EVENT-HOLD', 'EVENTHOLD', '—', '—', '—', 'petrol', 0, 0, 1, t0);
    insVeh(get(`SELECT id FROM users WHERE role='PROFESSOR'`).id, 'PR-500-PR', 'petrol', { make: 'Skoda', model: 'Octavia' });
    insVeh(get(`SELECT id FROM users WHERE role='STAFF'`).id, 'ST-600-ST', 'hybrid', { make: 'Toyota', model: 'Yaris' });

    // 39 physical spaces: 34 GENERAL (P01..P34), 3 EV (EV01..EV03), 2 ACCESSIBLE (ACC01..ACC02)
    const insSpace = (code, kind, zone, x, y, charger = 'NONE') =>
      run(`INSERT INTO spaces(code,kind,zone,x,y,charger_status,updated_at) VALUES(?,?,?,?,?,?,?)`, code, kind, zone, x, y, charger, t0);
    const AISLE_Y = [4, 12, 20, 28, 36];
    for (let i = 1; i <= 10; i++) insSpace(`P${String(i).padStart(2, '0')}`, 'GENERAL', 'A', 4 + 8 * (i - 1), 40);
    for (let i = 11; i <= 20; i++) insSpace(`P${i}`, 'GENERAL', 'B', 4 + 8 * (i - 11), 0);
    for (let i = 21; i <= 30; i++) insSpace(`P${i}`, 'GENERAL', 'C', 4 + 8 * (i - 21), 24);
    for (let i = 31; i <= 34; i++) insSpace(`P${i}`, 'GENERAL', 'D', 36 + 8 * (i - 31), 16);
    insSpace('EV01', 'EV', 'EV', 4, 16, 'OPERATIONAL');
    insSpace('EV02', 'EV', 'EV', 12, 16, 'OPERATIONAL');
    insSpace('EV03', 'EV', 'EV', 20, 16, 'FAULT');
    insSpace('ACC01', 'ACCESSIBLE', 'ACC', 4, 8);
    insSpace('ACC02', 'ACCESSIBLE', 'ACC', 12, 8);

    // tariffs (GEL per hour -> tetri). Displayed as editable defaults, not economically final.
    for (const [cat, label, rate] of [['student', 'Student', 150], ['staff', 'Staff', 250], ['professor', 'Professor', 200], ['guest', 'Guest', 400], ['organizer', 'Event office', 250]])
      run(`INSERT INTO tariffs(category,label,hourly_rate_tetri,active) VALUES(?,?,?,1)`, cat, label, rate);
    for (const [name, s, e, bp] of [['Night (21:00-08:00)', 1260, 480, 8000], ['Morning (08:00-11:00)', 480, 660, 10000],
      ['Peak (11:00-14:00)', 660, 840, 12000], ['Afternoon (14:00-17:00)', 840, 1020, 10000],
      ['Evening peak (17:00-21:00)', 1020, 1260, 13000]])
      run(`INSERT INTO tariff_periods(name,start_min,end_min,multiplier_bp,active) VALUES(?,?,?,?,1)`, name, s, e, bp);
    for (const [min, max, bp, label] of [[0, 49, 9000, 'Low demand'], [50, 74, 10000, 'Normal'], [75, 89, 12000, 'Increased'], [90, 100, 14000, 'High demand']])
      run(`INSERT INTO demand_bands(min_pct,max_pct,multiplier_bp,label) VALUES(?,?,?,?)`, min, max, bp, label);

    const defaults = {
      grace_minutes: 15, early_window_minutes: 15, max_price_tetri: 800, ev_charge_tetri_per_hour: 50,
      waitlist_offer_minutes: 15, block_unpaid_users: 0, reservation_horizon_days: 14,
      vip_default_release_minutes: 60, w1_utilization: 40, w2_fairness: 25, w3_waiting: 20, w4_conflicts: 15,
      gate_open_seconds: 8, anpr_auto_threshold: 0.95, anpr_secondary_threshold: 0.80,
      min_reservation_minutes: 15, max_reservation_hours: 10, min_billing_minutes: 15, demo_mode: 1,
      lecture_start_times: '540,675,810,945,1080,1205',
    };
    for (const [k, v] of Object.entries(defaults)) setConfig(k, v);

    // one active invitation for the demo guest (today 07:00 - 23:00 local)
    const d = new Date(t0); d.setHours(7, 0, 0, 0);
    const vf = d.getTime(), vt = vf + 16 * HOUR;
    const inv = run(`INSERT INTO invitations(code,email,user_id,created_by,valid_from,valid_to,max_spaces,created_at) VALUES(?,?,?,?,?,?,?,?)`,
      'GUEST-2026-001', 'guest.giorgi@cu.edu.ge', guest, organizer, vf, vt, 2, t0).lastInsertRowid;
    run(`UPDATE users SET accessible_permit=1 WHERE id=?`, s3);
    seedHistory(s1);
    db.exec('COMMIT');
    return { inv };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/* deterministic PRNG */
export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedHistory(seedUser) {
  if (get(`SELECT COUNT(*) c FROM hist_demand`).c > 0) return;
  const rnd = mulberry32(20260117);
  const lectures = [540, 675, 810, 945, 1080, 1205];      // 09:00, 11:15, 13:30, 15:45, 18:00, 20:05
  const DAYS = 70;
  const t0 = new Date(); t0.setHours(0, 0, 0, 0);
  const insD = db.prepare(`INSERT INTO hist_demand(day_index,dow,hour,occupancy,arrivals,departures,is_event,is_semester,category_mix) VALUES(?,?,?,?,?,?,?,?,?)`);
  const insR = db.prepare(`INSERT INTO hist_records(day_index,dow,arrival_hour,arrival_minute,category,duration_min,no_show,is_event,is_semester,hours_to_lecture,lead_time_h,past_no_shows,prev_duration) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);

  for (let d = 0; d < DAYS; d++) {
    const date = new Date(t0.getTime() - (DAYS - d) * DAY);
    const dow = date.getDay();                                   // 0 Sun
    const weekend = dow === 0 || dow === 6;
    const isEvent = dow >= 2 && dow <= 4 && rnd() < 0.22 ? 1 : 0; // afternoon conferences on some Tue-Thu
    const isSemester = weekend ? (rnd() < 0.25 ? 1 : 0) : (rnd() < 0.85 ? 1 : 0);
    let occ = 6;
    const dayRows = [];
    for (let h = 7; h <= 22; h++) {
      // demand curve: rises before each lecture start, decays after lecture+100min
      let arrivals = weekend ? 0 : 1.2;
      for (const L of lectures) {
        const hl = L / 60;
        const pre = Math.exp(-Math.pow((h + 0.5 - (hl - 0.55)) / 0.62, 2));
        arrivals += pre * (isSemester ? 9.5 : 4.5);
      }
      if (isEvent && h >= 12 && h <= 16) arrivals += 3.2;
      if (!isSemester) arrivals *= 0.45;
      arrivals = Math.max(0, Math.round(arrivals * (0.7 + rnd() * 0.6)));
      // departures: ~ 1/avg dwell of occupancy, longer after lecture ends
      let depRate = 0.16 + 0.12 * (weekend ? 0.4 : 1);
      for (const L of lectures) if (h >= Math.floor(L / 60) + 1 && h <= Math.floor(L / 60) + 3) depRate += 0.12;
      const departures = Math.max(0, Math.round(occ * depRate * (0.75 + rnd() * 0.5)));
      occ = Math.max(0, Math.min(39, occ + arrivals - departures + Math.round((rnd() - 0.5) * 3)));
      const mix = JSON.stringify({ student: 0.62, staff: 0.16, professor: 0.09, guest: 0.13 });
      insD.run(d, dow, h, +occ.toFixed(2), arrivals, departures, isEvent, isSemester, mix);
      dayRows.push({ h, occ });
    }
    // individual parking records
    const n = isSemester ? Math.round(18 + rnd() * 14) : Math.round(5 + rnd() * 6);
    for (let i = 0; i < n; i++) {
      const catR = rnd();
      const category = catR < 0.62 ? 'student' : catR < 0.78 ? 'staff' : catR < 0.87 ? 'professor' : 'guest';
      const L = lectures[Math.floor(rnd() * lectures.length)];
      const arrivalMin = Math.max(420, Math.min(1290, Math.round(L - 40 + (rnd() - 0.6) * 70)));
      const h = Math.floor(arrivalMin / 60), m = arrivalMin % 60;
      const hrsToLecture = Math.max(0, (L - arrivalMin) / 60);
      let dur = category === 'student' ? 95 : category === 'staff' ? 180 : category === 'professor' ? 150 : 120;
      dur += hrsToLecture < 0.3 ? 60 : 0; dur += (rnd() - 0.5) * 70; dur *= isEvent ? 1.15 : 1;
      dur = Math.max(20, Math.min(540, Math.round(dur)));
      // no-show DGP: logistic in category, booking lead time, proximity to lecture and history
      const lead = Math.round(1 + rnd() * 60);
      const past = Math.floor(rnd() * 3);
      const prev = Math.round(Math.max(20, dur + (rnd() - 0.5) * 60));
      const catZ = category === 'guest' ? 0.95 : category === 'student' ? 0.35 : category === 'staff' ? -0.55 : -0.75;
      const z = -2.55 + catZ + (hrsToLecture < 0.25 ? 0.9 : hrsToLecture < 1 ? 0.35 : 0) + past * 0.55 + (lead > 24 ? 0.6 : lead > 6 ? 0.15 : 0)
        + (weekend ? 0.45 : 0) + (isEvent && category === 'guest' ? 0.4 : 0) + (rnd() - 0.5) * 1.4;
      const noShow = 1 / (1 + Math.exp(-z)) > 0.5 ? 1 : 0;
      insR.run(d, dow, h, m, category, dur, noShow, isEvent, isSemester, +hrsToLecture.toFixed(2), lead, past, prev);
    }
  }
  // a couple of demo events for the current week
  const day = new Date(); day.setHours(14, 0, 0, 0);
  const org = get(`SELECT id FROM users WHERE role='ORGANIZER'`).id;
  run(`INSERT INTO events(title,organizer_id,starts_at,ends_at,attendees,expected_vehicles,vip_required,status,notes,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    'Caucasus AI Forum 2026', org, day.getTime() + DAY, day.getTime() + DAY + 4 * HOUR, 35, 8, 1, 'PLANNED', 'Afternoon conference, 35 attendees.', t0.getTime());
}

export { normPlate };
