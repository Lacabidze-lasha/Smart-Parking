// Business services. Every write path enforces the knowledge-base rules inside a
// SQLite transaction (BEGIN IMMEDIATE), so concurrent requests cannot double-book.
import { createHmac, timingSafeEqual } from 'node:crypto';
import * as db from './db.mjs';
import { all, get, run, tx, now, audit, config, configNum, setConfig, HOUR, MIN, DAY, hashPass, token, normPlate } from './db.mjs';
import { evaluate, explain, ruleCatalog } from './kb.mjs';
import * as pricing from './pricing.mjs';
import * as search from './ai/search.mjs';
import * as ml from './ai/ml.mjs';
import * as unc from './ai/uncertainty.mjs';
import * as opt from './ai/optimizer.mjs';

/* ------------------------------------------------------------------ errors */
export class AppError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status; this.code = code; this.extra = extra;
  }
}
const err = (status, code, en, ka, extra = {}) => { throw new AppError(status, code, en, { message_en: en, message_ka: ka, ...extra }); };
export const msg = (en, ka) => ({ en, ka });

/* ------------------------------------------------------------------ utils */
export function plateFormat(p) {
  const n = normPlate(p);
  return n.length === 7 ? `${n.slice(0, 2)}-${n.slice(2, 5)}-${n.slice(5)}` : String(p || '').toUpperCase();
}
export const ts = (v) => Number(v);
const cfgAll = () => ({
  grace_minutes: configNum('grace_minutes', 15), early_window_minutes: configNum('early_window_minutes', 15),
  max_price_tetri: configNum('max_price_tetri', 800), ev_charge_tetri_per_hour: configNum('ev_charge_tetri_per_hour', 50),
  waitlist_offer_minutes: configNum('waitlist_offer_minutes', 15), block_unpaid_users: configNum('block_unpaid_users', 0),
  reservation_horizon_days: configNum('reservation_horizon_days', 14), min_reservation_minutes: configNum('min_reservation_minutes', 15),
  max_reservation_hours: configNum('max_reservation_hours', 10), anpr_auto_threshold: configNum('anpr_auto_threshold', 0.95),
  anpr_secondary_threshold: configNum('anpr_secondary_threshold', 0.80),
});

/* ------------------------------------------------------------------- auth */
const secret = () => config('session_secret', null) || (() => { const s = token(24); setConfig('session_secret', s); return s; })();
export function makeSession(userId) {
  const sig = createHmac('sha256', secret()).update(String(userId)).digest('base64url').slice(0, 24);
  return `${userId}.${sig}`;
}
export function userFromToken(t) {
  if (!t) return null;
  const [id, sig] = String(t).split('.');
  if (!id || !sig) return null;
  const want = createHmac('sha256', secret()).update(String(id)).digest('base64url').slice(0, 24);
  if (sig.length !== want.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  return getUser(Number(id)) || null;
}
export function login(email, password) {
  const u = get(`SELECT * FROM users WHERE lower(email)=lower(?)`, String(email || '').trim());
  if (!u || u.pass_hash !== hashPass(password || '')) err(401, 'BAD_CREDENTIALS', 'Invalid email or password.', 'ელფოსტა ან პაროლი არასწორია.');
  audit(u, 'LOGIN', 'user', u.id, {});
  return { token: makeSession(u.id), user: publicUser(u) };
}
export const publicUser = (u) => u && ({
  id: u.id, name: u.name, email: u.email, role: u.role, category: u.category,
  accessible_permit: !!u.accessible_permit, unpaid_balance_tetri: u.unpaid_balance_tetri,
});
export const getUser = (id) => get(`SELECT * FROM users WHERE id=?`, id);
export const getVehicle = (id) => get(`SELECT * FROM vehicles WHERE id=?`, id);
export const getSpace = (id) => get(`SELECT * FROM spaces WHERE id=?`, id);
export const getSpaceByCode = (code) => get(`SELECT * FROM spaces WHERE code=?`, code);
export const getReservation = (id) => get(`SELECT r.*, s.code AS space_code, s.kind AS space_kind, v.normalized_plate, v.plate AS vehicle_plate, v.is_ev, u.name AS user_name, u.category AS user_category
  FROM reservations r JOIN spaces s ON s.id=r.space_id JOIN vehicles v ON v.id=r.vehicle_id JOIN users u ON u.id=r.user_id WHERE r.id=?`, id);
export const requireRole = (user, roles) => { if (!user || !roles.includes(user.role)) err(403, 'FORBIDDEN', 'You do not have permission for this action.', 'ამ მოქმედების უფლება არ გაქვთ.'); return user; };

/* -------------------------------------------------------- space status */
export function spaceDerived(s, t = now()) {
  const session = get(`SELECT id FROM parking_sessions WHERE space_id=? AND status IN ('ACTIVE')`, s.id);
  if (s.base_status === 'OUT_OF_SERVICE') return 'OUT_OF_SERVICE';
  if (session) return 'OCCUPIED';
  const held = get(`SELECT id FROM reservations WHERE space_id=? AND status IN ('CONFIRMED','CHECKED_IN') AND arrival_ts<=? AND departure_ts>?`, s.id, t, t);
  if (held) return 'RESERVED';
  return 'AVAILABLE';
}
function decorateSpaces(t = now()) {
  const spaces = all(`SELECT * FROM spaces ORDER BY id`);
  const sessions = all(`SELECT space_id, id, entry_ts, planned_departure FROM parking_sessions WHERE status='ACTIVE'`);
  const holds = all(`SELECT space_id, id, code, arrival_ts, departure_ts, user_id FROM reservations WHERE status IN ('CONFIRMED','CHECKED_IN') AND arrival_ts<=? AND departure_ts>?`, t, t);
  const sMap = new Map(sessions.map(x => [x.space_id, x])), hMap = new Map(holds.map(x => [x.space_id, x]));
  return spaces.map(s => {
    let status = 'AVAILABLE';
    if (hMap.has(s.id)) status = 'RESERVED';
    if (sMap.has(s.id)) status = 'OCCUPIED';
    if (s.base_status === 'OUT_OF_SERVICE') status = 'OUT_OF_SERVICE';
    const vip = s.vip_until && s.vip_until > t;
    return {
      id: s.id, code: s.code, kind: s.kind, zone: s.zone, x: s.x, y: s.y, status, vip: !!vip,
      vip_until: vip ? s.vip_until : null, vip_note: vip ? s.vip_note : null,
      charger_status: s.charger_status, charging_ok: s.kind === 'EV' && s.charger_status === 'OPERATIONAL',
      session: sMap.get(s.id) || null, hold: hMap.get(s.id) || null,
    };
  });
}

/* --------------------------------------------------------- pricing helpers */
const semesterNow = (t) => { const d = new Date(t).getDay(); return d >= 1 && d <= 5 ? 1 : 0; };
function eventAt(t) {
  return get(`SELECT * FROM events WHERE status IN ('PLANNED','ACTIVE') AND starts_at<=? AND ends_at>=?`, t, t) || null;
}
function occupancyNow(t = now()) {
  const occ = get(`SELECT COUNT(*) c FROM parking_sessions WHERE status='ACTIVE'`).c +
    get(`SELECT COUNT(*) c FROM reservations WHERE status='CONFIRMED' AND arrival_ts<=? AND departure_ts>?`, t, t).c;
  return Math.min(39, occ);
}
/** Forecasted occupancy percentage used by the demand multiplier. */
export function occupancyPctFor(t, ref = now()) {
  const d = new Date(t);
  const cur = occupancyNow(ref);
  const hrs = (t - ref) / HOUR;
  const f = ml.forecastOccupancy({ dow: d.getDay(), hour: d.getHours(), curMin: d.getMinutes(), isEvent: !!eventAt(t), isSemester: semesterNow(t), curOcc: cur });
  const pct = hrs <= 0.6 ? Math.max(cur / 39 * 100, f.pct30) : hrs <= 1.2 ? f.pct60 : f.pct120;
  return +Math.max(0, Math.min(100, pct)).toFixed(1);
}

function quoteFor(user, from, to, space) {
  const occupancyPct = occupancyPctFor(from);
  const evMinutes = space && space.kind === 'EV' ? (to - from) / MIN : 0;
  return pricing.quote({ category: user.category, from, to, evMinutes, occupancyPct });
}

/* -------------------------------------------------------- reservation search */
function lotGraph() { return search.buildGraph(all(`SELECT * FROM spaces`)); }

function conflictsForSpace(spaceId, from, to, excludeId = null) {
  return all(`SELECT * FROM reservations WHERE space_id=? AND status IN ('CONFIRMED','CHECKED_IN','PENDING') AND arrival_ts < ? AND departure_ts > ? AND id IS NOT ?`, spaceId, to, from, excludeId);
}
function userActiveReservations(userId, excludeId = null) {
  return all(`SELECT * FROM reservations WHERE user_id=? AND status IN ('CONFIRMED','CHECKED_IN','PENDING') AND departure_ts > ? AND id IS NOT ?`, userId, now() - 5 * MIN, excludeId);
}
function vehicleOverlaps(vehicleId, from, to, excludeId = null) {
  return all(`SELECT * FROM reservations WHERE vehicle_id=? AND status IN ('CONFIRMED','CHECKED_IN','PENDING') AND arrival_ts < ? AND departure_ts > ? AND id IS NOT ?`, vehicleId, to, from, excludeId);
}
function invitationFor(user, from, to) {
  const inv = get(`SELECT * FROM invitations WHERE user_id=? AND status='ACTIVE' ORDER BY id DESC LIMIT 1`, user.id);
  if (!inv) return { invitation: null, invitationUsage: 0 };
  const usage = get(`SELECT COUNT(*) c FROM reservations WHERE user_id=? AND status IN ('CONFIRMED','CHECKED_IN','PENDING','COMPLETED') AND arrival_ts>=? AND arrival_ts<=?`,
    user.id, inv.valid_from || 0, inv.valid_to || 9e15).c;
  return { invitation: inv, invitationUsage: usage };
}

/** Check every rule and return the KB verdict for a candidate space. */
function checkReservation(user, vehicle, space, from, to, selfId = null) {
  const { invitation, invitationUsage } = invitationFor(user, from, to);
  return evaluate('reserve', {
    user, vehicle, space, from, to, now: now(), cfg: cfgAll(), invitation, invitationUsage,
    activeUserReservations: userActiveReservations(user.id, selfId),
    vehicleConflicts: vehicleOverlaps(vehicle.id, from, to, selfId),
    spaceConflicts: conflictsForSpace(space.id, from, to, selfId),
    selfReservationId: selfId,
  });
}

function compatible(space, vehicle) {
  if (space.base_status !== 'AVAILABLE') return false;
  if (space.kind === 'EV') return !!vehicle.is_ev && space.charger_status === 'OPERATIONAL';
  if (space.kind === 'ACCESSIBLE') return true; // permit checked by KB per user
  return true;
}

/* ============================================================ RESERVATIONS */

export function listAvailableOptions(user, vehicleId, from, to) {
  const vehicle = getVehicle(vehicleId);
  if (!vehicle || vehicle.user_id !== user.id) err(400, 'VEHICLE', 'Vehicle not found for this user.', 'ავტომობილი ვერ მოიძებნა.');
  const graph = lotGraph();
  const spaces = all(`SELECT * FROM spaces`);
  const out = [];
  for (const s of spaces) {
    if (!compatible(s, vehicle)) continue;
    const verdict = checkReservation(user, vehicle, s, from, to);
    const route = search.astar(graph, search.GATE.id, `bay:${s.code}`);
    out.push({
      code: s.code, kind: s.kind, zone: s.zone, id: s.id, vip: !!(s.vip_until && s.vip_until > now()),
      eligible: verdict.decision !== 'DENY', rule: verdict.rule, detail: verdict.detail,
      message: verdict.message, distanceM: route.distance,
    });
  }
  return out.sort((a, b) => Number(b.eligible) - Number(a.eligible) || (a.distanceM ?? 999) - (b.distanceM ?? 999) || a.code.localeCompare(b.code));
}

/** Preview: price + rule trace + the bay the allocator would pick. Nothing is written. */
export function previewReservation(user, { vehicleId, from, to }) {
  const vehicle = getVehicle(Number(vehicleId));
  if (!vehicle || vehicle.user_id !== user.id) err(400, 'VEHICLE', 'Vehicle not found for this user.', 'ავტომობილი ვერ მოიძებნა.');
  from = ts(from); to = ts(to);
  const options = listAvailableOptions(user, vehicle.id, from, to);
  const best = options.find(o => o.eligible);
  const quote = pricing.quote({ category: user.category, from, to, evMinutes: best?.kind === 'EV' ? (to - from) / MIN : 0, occupancyPct: occupancyPctFor(from) });
  const traceVerdict = best ? checkReservation(user, vehicle, getSpaceByCode(best.code), from, to) : evaluate('reserve', {
    user, vehicle, space: { kind: 'GENERAL', base_status: 'AVAILABLE' }, from, to, now: now(), cfg: cfgAll(),
    activeUserReservations: userActiveReservations(user.id), vehicleConflicts: vehicleOverlaps(vehicle.id, from, to),
    spaceConflicts: [], invitation: invitationFor(user, from, to).invitation, invitationUsage: invitationFor(user, from, to).invitationUsage,
  });
  return {
    space: best ? { code: best.code, kind: best.kind, zone: best.zone, distanceM: best.distanceM, vip: best.vip } : null,
    eligible: !!best, decision: traceVerdict.decision, rule: traceVerdict.rule, message: traceVerdict.message, detail: traceVerdict.detail,
    trace: traceVerdict.trace, quote, options: options.slice(0, 12),
    alternatives: best ? null : suggestAlternatives(from, to, options),
    occupancyPct: occupancyPctFor(from), expectedDurationMin: ml.predictDuration({ category: user.category, hour: new Date(from).getHours(), minute: new Date(from).getMinutes(), dow: new Date(from).getDay(), hoursToLecture: 1 }),
    noShow: unc.noShowProbability({ category: user.category, hoursToLecture: 1, pastNoShows: 0, leadTimeH: Math.max(0.1, (from - now()) / HOUR), dow: new Date(from).getDay() }),
  };
}

function suggestAlternatives(from, to, options) {
  // nearest free interval: scan +30..+240 min for a window where an eligible bay exists
  const dur = to - from;
  for (const shift of [30, 60, 90, 120, 180, 240, 360]) {
    for (const s of [1, -1]) {
      const f2 = from + s * shift * MIN;
      if (f2 < now() - 5 * MIN) continue;
      const opt = options.find(o => {
        const c = conflictsForSpace(o.id, f2, f2 + dur);
        return o.eligible && c.length === 0;
      });
      if (opt) return { suggestedFrom: f2, suggestedTo: f2 + dur, spaceCode: opt.code };
    }
  }
  return null;
}

/** Create a reservation atomically. */
export function createReservation(user, { vehicleId, from, to, spaceCode = null, source = 'WEB', acceptWaitlist = true, eventId = null, notes = null }) {
  from = ts(from); to = ts(to);
  const decision = tx(() => {
    const t = now();
    const vehicle = getVehicle(Number(vehicleId));
    if (!vehicle || vehicle.user_id !== user.id) err(400, 'VEHICLE', 'Vehicle not found for this user.', 'ავტომობილი ვერ მოიძებნა.');
    if (userActiveReservations(user.id).length) {
      throw new AppError(409, 'RB-06', 'Active reservation exists', {
        message_en: 'You already hold an active reservation. One active reservation per person is allowed.',
        message_ka: 'თქვენ უკვე გაქვთ აქტიური ჯავშანი. ერთი აქტიური ჯავშანი ერთ პირზე.', rule: 'RB-06' });
    }
    const graph = lotGraph();
    let candidates;
    if (spaceCode) {
      const s = getSpaceByCode(spaceCode);
      if (!s) err(404, 'SPACE', 'Parking space not found.', 'ადგილი ვერ მოიძებნა.');
      candidates = [s];
    } else {
      const spaces = all(`SELECT * FROM spaces`).filter(s => compatible(s, vehicle));
      candidates = spaces.map(s => ({ s, d: search.astar(graph, search.GATE.id, `bay:${s.code}`).distance ?? 999 }))
        .sort((a, b) => a.d - b.d || a.s.code.localeCompare(b.s.code)).map(x => x.s);
    }
    let chosen = null, lastVerdict = null;
    for (const s of candidates) {
      const v = checkReservation(user, vehicle, s, from, to);
      lastVerdict = v;
      if (v.decision !== 'DENY') { chosen = s; break; }
      if (spaceCode) break;
    }
    if (!chosen) {
      const waitlistable = acceptWaitlist && !['RB-06', 'RB-07'].includes(lastVerdict?.rule) && (!spaceCode || lastVerdict?.rule === 'RB-15');
      if (!waitlistable) {
        throw new AppError(409, lastVerdict?.rule || 'UNAVAILABLE', 'No eligible space', {
          message_en: lastVerdict?.message?.en || 'No eligible parking space for the requested interval.',
          message_ka: lastVerdict?.message?.ka || 'მოთხოვნილ ინტერვალზე შესაფერისი ადგილი არ არის.',
          rule: lastVerdict?.rule, detail: lastVerdict?.detail, trace: lastVerdict?.trace,
        });
      }
      // waiting list — never an imaginary reservation
      const q = pricing.quote({ category: user.category, from, to, occupancyPct: occupancyPctFor(from) });
      const priority = waitingPriority(user, from, to);
      const w = run(`INSERT INTO waitlist(user_id,vehicle_id,requested_from,requested_to,category,kind_pref,priority_score,status,created_at) VALUES(?,?,?,?,?,?,?,'WAITING',?)`,
        user.id, vehicle.id, from, to, user.category, vehicle.is_ev ? 'EV' : 'ANY', priority, t);
      audit(user, 'WAITLIST_JOIN', 'waitlist', w.lastInsertRowid, { from, to });
      const position = get(`SELECT COUNT(*) c FROM waitlist WHERE status='WAITING' AND created_at<=?`, t).c;
      const alt = suggestAlternatives(from, to, listAvailableOptions(user, vehicle.id, from, to));
      return { waitlisted: true, waitlistId: Number(w.lastInsertRowid), position, priority: +priority.toFixed(2), quote: q, alternatives: alt,
        message: { en: 'No space is free for the whole interval. You are on the waiting list and will be offered a bay when one is released.', ka: 'მთელ ინტერვალზე თავისუფალი ადგილი არ არის. დაემატეთ მოლოდინის სიას და ადგილის გათავისუფლებისას შემოგთავაზებთ.' } };
    }
    const quote = pricing.quote({ category: user.category, from, to, evMinutes: chosen.kind === 'EV' ? (to - from) / MIN : 0, occupancyPct: occupancyPctFor(from) });
    const snapshot = pricing.snapshotFor(user.category, occupancyPctFor(from), from, to);
    const code = 'CU-' + Math.random().toString(36).slice(2, 8).toUpperCase();
    const r = run(`INSERT INTO reservations(code,user_id,vehicle_id,space_id,arrival_ts,departure_ts,status,category,source,quoted_total,quote_json,tariff_snapshot,access_token,qr_token,notes,created_at,event_id)
      VALUES(?,?,?,?,?,?,'CONFIRMED',?,?,?,?,?,?,?,?,?,?)`,
      code, user.id, vehicle.id, chosen.id, from, to, user.category, source, quote.totalTetri, JSON.stringify(quote), JSON.stringify(snapshot),
      token(12), 'QR-' + token(9), notes, t, eventId);
    const id = Number(r.lastInsertRowid);
    audit(user, 'RESERVATION_CREATE', 'reservation', id, { code, space: chosen.code, from, to, total: quote.totalTetri, source });
    return { reservation: getReservation(id), quote, space: chosen.code, message: { en: 'Reservation confirmed.', ka: 'ჯავშანი დადასტურდა.' } };
  });
  return decision;
}

function waitingPriority(user, from, to) {
  const base = { student: 1.0, staff: 1.15, professor: 1.2, guest: 0.9, organizer: 1.0 }[user.category] || 1;
  const earlier = Math.max(0, 1 - (from - now()) / (DAY));           // sooner requests weigh more
  return base + earlier * 0.5 + (user.unpaid_balance_tetri ? -0.2 : 0);
}

export function cancelReservation(user, id) {
  return tx(() => {
    const r = getReservation(id);
    if (!r) err(404, 'NOT_FOUND', 'Reservation not found.', 'ჯავშანი ვერ მოიძებნა.');
    if (r.user_id !== user.id && !['ADMIN', 'ORGANIZER'].includes(user.role)) err(403, 'FORBIDDEN', 'Not your reservation.', 'ეს თქვენი ჯავშანი არ არის.');
    if (!['CONFIRMED', 'PENDING'].includes(r.status)) err(409, 'STATE', `Reservation is ${r.status} and cannot be cancelled.`, `ჯავშნის სტატუსი ${r.status} — გაუქმება შეუძლებელია.`);
    run(`UPDATE reservations SET status='CANCELLED', closed_at=? WHERE id=?`, now(), id);
    audit(user, 'RESERVATION_CANCEL', 'reservation', id, { code: r.code });
    if (r.status === 'PENDING') releaseWaitlistOffer(id);
    promoteWaitlist(r.space_id);
    return { ok: true, reservation: getReservation(id) };
  });
}

/** Extend a reservation. Must re-check conflicts, forecasted demand and re-price. */
export function extendReservation(user, id, newDeparture) {
  newDeparture = ts(newDeparture);
  return tx(() => {
    const t = now();
    const r = getReservation(id);
    if (!r) err(404, 'NOT_FOUND', 'Reservation not found.', 'ჯავშანი ვერ მოიძებნა.');
    if (r.user_id !== user.id && user.role !== 'ADMIN') err(403, 'FORBIDDEN', 'Not your reservation.', 'ეს თქვენი ჯავშანი არ არის.');
    if (!['CONFIRMED', 'CHECKED_IN'].includes(r.status)) err(409, 'STATE', 'Only active reservations can be extended.', 'გაგრძელება მხოლოდ აქტიურ ჯავშანზეა შესაძლებელი.');
    if (newDeparture <= r.departure_ts) err(400, 'INTERVAL', 'New departure must be later than the current departure.', 'ახალი გასვლის დრო უნდა იყოს მიმდინარეზე გვიან.');
    if (newDeparture - r.arrival_ts > cfgAll().max_reservation_hours * HOUR) err(400, 'RB-05', 'Extension exceeds the maximum total reservation length.', 'გაგრძელება აღემატება მაქსიმალურ ხანგრძლივობას.');
    const conflict = conflictsForSpace(r.space_id, r.departure_ts, newDeparture, r.id);
    if (conflict.length) {
      audit(user, 'EXTENSION_REJECTED', 'reservation', id, { reason: 'CONFLICT', conflict: conflict[0].code });
      return { approved: false, reason: 'CONFLICT', rule: 'RB-15', conflict: { code: conflict[0].code, arrival_ts: conflict[0].arrival_ts },
        message: { en: 'Another confirmed reservation depends on this bay. The space must be released by the current departure time.', ka: 'ამ ადგილზე სხვა დადასტურებული ჯავშანია. ადგილი უნდა გათავისუფლდეს მიმდინარე გასვლის დროს.' } };
    }
    // predicted demand check
    const demandPct = occupancyPctFor(newDeparture);
    const limit = configNum('extend_demand_limit_pct', 96);
    if (demandPct > limit) {
      audit(user, 'EXTENSION_REJECTED', 'reservation', id, { reason: 'DEMAND', demandPct });
      return { approved: false, reason: 'DEMAND', rule: 'AI-DEMAND', demandPct,
        message: { en: `Forecasted occupancy is ${demandPct}% at the requested end time; the extension is refused to protect capacity for incoming reservations.`, ka: `მოთხოვნილ დროს პროგნოზირებული დატვირთულობა ${demandPct}%-ია; გაგრძელება უარყოფილია ადგილის ხელმისაწვდომობის დასაცავად.` } };
    }
    const delta = pricing.quote({ category: r.category, from: r.departure_ts, to: newDeparture, evMinutes: r.space_kind === 'EV' ? (newDeparture - r.departure_ts) / MIN : 0, occupancyPct: demandPct });
    const snapshot = pricing.snapshotFor(r.category, demandPct, newDeparture, newDeparture);
    run(`UPDATE reservations SET departure_ts=?, extension_count=extension_count+1 WHERE id=?`, newDeparture, id);
    run(`INSERT INTO extensions(reservation_id,old_departure,new_departure,delta_tetri,quote_json,status,created_at) VALUES(?,?,?,?,?,'APPROVED',?)`,
      id, r.departure_ts, newDeparture, delta.totalTetri, JSON.stringify({ quote: delta, snapshot }), t);
    const ses = get(`SELECT * FROM parking_sessions WHERE reservation_id=? AND status='ACTIVE'`, id);
    if (ses) run(`UPDATE parking_sessions SET planned_departure=? WHERE id=?`, newDeparture, ses.id);
    audit(user, 'EXTENSION_APPROVED', 'reservation', id, { oldDeparture: r.departure_ts, newDeparture, delta: delta.totalTetri, demandPct });
    const total = get(`SELECT COALESCE(SUM(delta_tetri),0) s FROM extensions WHERE reservation_id=? AND status='APPROVED'`, id).s;
    return { approved: true, reservation: getReservation(id), quote: delta, extensionTotalTetri: total,
      message: { en: 'Extension approved and re-priced at the current tariff.', ka: 'გაგრძელება დამტკიცდა და გადაითვალა მიმდინარე ტარიფით.' } };
  });
}

/* ============================================================== WAITING LIST */
export function listWaitlist() {
  return all(`SELECT w.*, u.name AS user_name, u.role, v.plate FROM waitlist w JOIN users u ON u.id=w.user_id JOIN vehicles v ON v.id=w.vehicle_id ORDER BY w.created_at`);
}
function releaseWaitlistOffer(reservationId) {
  const w = get(`SELECT * FROM waitlist WHERE offered_reservation_id=? AND status='OFFERED'`, reservationId);
  if (w) run(`UPDATE waitlist SET status='EXPIRED', offered_reservation_id=NULL, offer_expires_at=NULL WHERE id=?`, w.id);
}
/** Offer a freed bay to the first compatible waiting request. */
export function promoteWaitlist(spaceId, t = now()) {
  const space = getSpace(spaceId);
  if (!space || space.base_status !== 'AVAILABLE') return;
  const waiting = all(`SELECT w.*, u.role, u.accessible_permit, u.unpaid_balance_tetri, v.is_ev, v.user_id AS vu, v.verified
    FROM waitlist w JOIN users u ON u.id=w.user_id JOIN vehicles v ON v.id=w.vehicle_id
    WHERE w.status='WAITING' ORDER BY w.priority_score DESC, w.created_at ASC`);
  for (const w of waiting) {
    if (w.vu !== w.user_id || !w.verified) continue;
    if (space.kind === 'EV' && !(w.is_ev && space.charger_status === 'OPERATIONAL')) continue;
    if (space.kind === 'ACCESSIBLE' && !w.accessible_permit && w.role !== 'ADMIN') continue;
    if (configNum('block_unpaid_users', 0) && w.unpaid_user_balance) continue;
    if (w.requested_to < t) { run(`UPDATE waitlist SET status='EXPIRED' WHERE id=?`, w.id); continue; }
    const from = Math.max(w.requested_from, t + 5 * MIN), to = Math.max(w.requested_to, from + 30 * MIN);
    const conflicts = conflictsForSpace(spaceId, from, to);
    if (conflicts.length) continue;
    const user = getUser(w.user_id);
    if (userActiveReservations(user.id).length) { run(`UPDATE waitlist SET status='EXPIRED' WHERE id=?`, w.id); continue; }
    const quote = pricing.quote({ category: user.category, from, to, evMinutes: space.kind === 'EV' ? (to - from) / MIN : 0, occupancyPct: occupancyPctFor(from) });
    const snapshot = pricing.snapshotFor(user.category, occupancyPctFor(from), from, to);
    const code = 'CU-' + Math.random().toString(36).slice(2, 8).toUpperCase();
    const offerUntil = t + configNum('waitlist_offer_minutes', 15) * MIN;
    const r = run(`INSERT INTO reservations(code,user_id,vehicle_id,space_id,arrival_ts,departure_ts,status,category,source,quoted_total,quote_json,tariff_snapshot,access_token,qr_token,notes,created_at)
      VALUES(?,?,?,?,?,?,'PENDING',?,?,?,?,?,?,?,?,?)`,
      code, user.id, w.vehicle_id, space.id, from, to, user.category, 'WAITLIST', quote.totalTetri, JSON.stringify(quote), JSON.stringify(snapshot),
      token(12), 'QR-' + token(9), `Offered from waiting list until ${new Date(offerUntil).toISOString()}`, t);
    const rid = Number(r.lastInsertRowid);
    run(`UPDATE waitlist SET status='OFFERED', offered_reservation_id=?, offer_expires_at=? WHERE id=?`, rid, offerUntil, w.id);
    run(`INSERT INTO audit_logs(actor_id,actor_name,action,entity,entity_id,detail_json,created_at) VALUES(NULL,'system','WAITLIST_OFFER','reservation',?,?,?)`,
      String(rid), JSON.stringify({ waitlistId: w.id, space: space.code, offerUntil }), t);
    return { reservationId: rid, waitlistId: w.id, space: space.code };
  }
}

export function respondToOffer(user, waitlistId, accept) {
  return tx(() => {
    const w = get(`SELECT * FROM waitlist WHERE id=?`, waitlistId);
    if (!w || w.user_id !== user.id) err(404, 'NOT_FOUND', 'Offer not found.', 'შეთავაზება ვერ მოიძებნა.');
    if (w.status !== 'OFFERED' || !w.offered_reservation_id) err(409, 'STATE', 'No active offer.', 'აქტიური შეთავაზება არ არის.');
    const r = getReservation(w.offered_reservation_id);
    if (r.status !== 'PENDING') err(409, 'STATE', 'Offer already handled.', 'შეთავაზება უკვე დამუშავებულია.');
    if (now() > w.offer_expires_at) { run(`UPDATE waitlist SET status='EXPIRED' WHERE id=?`, w.id); run(`UPDATE reservations SET status='EXPIRED', closed_at=? WHERE id=?`, now(), r.id); throw new AppError(409, 'EXPIRED', 'Offer expired', { message_en: 'The offer has expired.', message_ka: 'შეთავაზების ვადა გასულია.' }); }
    if (!accept) {
      run(`UPDATE waitlist SET status='DECLINED' WHERE id=?`, w.id);
      run(`UPDATE reservations SET status='CANCELLED', closed_at=? WHERE id=?`, now(), r.id);
      run(`DELETE FROM reservations WHERE id=?`, r.id);
      promoteWaitlist(r.space_id);
      return { ok: true, accepted: false };
    }
    run(`UPDATE reservations SET status='CONFIRMED', source='WAITLIST' WHERE id=?`, r.id);
    run(`UPDATE waitlist SET status='FULFILLED' WHERE id=?`, w.id);
    audit(user, 'WAITLIST_ACCEPT', 'reservation', r.id, { waitlistId });
    return { ok: true, accepted: true, reservation: getReservation(r.id) };
  });
}

/* ========================================================== HOUSEKEEPING */
/** Expire no-shows, lapsed offers, stale VIP designations. Safe to call anytime. */
export function housekeeping(t = now()) {
  const out = { noShows: [], offersExpired: [], vipReleased: 0 };
  const graceMs = cfgAll().grace_minutes * MIN;
  const late = all(`SELECT * FROM reservations WHERE status='CONFIRMED' AND arrival_ts + ? < ?`, graceMs, t);
  for (const r of late) {
    tx(() => {
      run(`UPDATE reservations SET status='NO_SHOW', closed_at=? WHERE id=? AND status='CONFIRMED'`, t, r.id);
      audit(null, 'system', 'RESERVATION_NO_SHOW', 'reservation', r.id, { code: r.code, space_id: r.space_id });
      out.noShows.push(r.code);
      promoteWaitlist(r.space_id, t);
    });
  }
  const offers = all(`SELECT w.*, r.space_id FROM waitlist w JOIN reservations r ON r.id=w.offered_reservation_id WHERE w.status='OFFERED' AND w.offer_expires_at < ?`, t);
  for (const w of offers) {
    tx(() => {
      run(`UPDATE waitlist SET status='EXPIRED', offered_reservation_id=NULL WHERE id=?`, w.id);
      run(`UPDATE reservations SET status='EXPIRED', closed_at=? WHERE id=?`, t, w.offered_reservation_id);
      out.offersExpired.push(w.id);
      promoteWaitlist(w.space_id, t);
    });
  }
  const vips = all(`SELECT id, code FROM spaces WHERE vip_until IS NOT NULL AND vip_until <= ?`, t);
  if (vips.length) {
    run(`UPDATE spaces SET vip_until=NULL, vip_note=NULL, vip_reservation_id=NULL WHERE vip_until IS NOT NULL AND vip_until <= ?`, t);
    out.vipReleased = vips.length;
    audit(null, 'system', 'VIP_RELEASED', 'spaces', vips.map(v => v.code).join(','), {});
  }
  // overdue sessions are flagged (not auto-closed: the vehicle is physically there)
  run(`UPDATE parking_sessions SET overstay=1 WHERE status='ACTIVE' AND planned_departure IS NOT NULL AND planned_departure < ? AND overstay=0`, t);
  return out;
}

/* ================================================================== GATE */
function reservationForPlate(plate, t) {
  const cands = all(`SELECT r.*, s.code AS space_code, s.kind AS space_kind, s.base_status, s.charger_status, v.normalized_plate, v.plate AS vehicle_plate FROM reservations r JOIN spaces s ON s.id=r.space_id
    JOIN vehicles v ON v.id=r.vehicle_id WHERE v.normalized_plate=? AND r.status IN ('CONFIRMED','CHECKED_IN') ORDER BY r.arrival_ts`, normPlate(plate));
  if (!cands.length) return null;
  const inWindow = cands.find(r => t <= r.arrival_ts + cfgAll().grace_minutes * MIN && t >= r.arrival_ts - cfgAll().early_window_minutes * MIN);
  if (inWindow) return inWindow;
  const upcoming = cands.filter(r => r.arrival_ts > t).sort((a, b) => a.arrival_ts - b.arrival_ts)[0];
  if (upcoming) return upcoming;
  return cands.find(r => r.status === 'CONFIRMED') || cands[0];
}
function lastReservationForPlate(plate) {
  return get(`SELECT r.*, s.code AS space_code, v.normalized_plate FROM reservations r JOIN spaces s ON s.id=r.space_id JOIN vehicles v ON v.id=r.vehicle_id
    WHERE v.normalized_plate=? ORDER BY r.created_at DESC LIMIT 1`, normPlate(plate));
}

/**
 * Entry decision. Never opens the gate on an AI guess: the KB must return ALLOW.
 * method: ANPR | QR | MANUAL | OVERRIDE (admin only, audited).
 */
export function gateEntry({ plate, confidence = null, method = 'ANPR', qrToken = null, actor = null, overrideReason = null, imageRef = null, source = 'UPLOAD', silent = false }) {
  housekeeping();
  const t = now();
  const cfg = cfgAll();
  const norm = normPlate(plate);
  const fmt = plateFormat(norm);
  const record = (decision, reason, extra = {}) => {
    run(`INSERT INTO camera_events(source,plate_text,confidence,secondary_required,decision,reason,reservation_id,session_id,image_ref,model,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      source, fmt, confidence, decision.includes('SECONDARY') || decision.includes('MANUAL') ? 1 : 0, decision, reason,
      extra.reservation_id ?? null, extra.session_id ?? null, imageRef, 'MLP-OCR (client-side) + KB rules', t);
    if (!silent) run(`INSERT INTO gate_events(direction,plate,decision,reason,reservation_id,session_id,override,actor_id,created_at) VALUES('ENTRY',?,?,?,?,?,?,?,?)`,
      fmt, decision, reason, extra.reservation_id ?? null, extra.session_id ?? null, method === 'OVERRIDE' ? 1 : 0, actor?.id ?? null, t);
    return { id: Number(get(`SELECT last_insert_rowid() id`).id) };
  };

  let reservation = null;
  if (method === 'QR' && qrToken) {
    reservation = get(`SELECT r.*, s.code AS space_code, s.kind AS space_kind, s.base_status, s.charger_status, v.normalized_plate, v.plate AS vehicle_plate FROM reservations r JOIN spaces s ON s.id=r.space_id JOIN vehicles v ON v.id=r.vehicle_id WHERE r.qr_token=?`, qrToken) || null;
    if (reservation && norm && reservation.status !== 'CONFIRMED') { /* evaluated below */ }
  } else if (method !== 'OVERRIDE') {
    reservation = reservationForPlate(norm, t);
  }

  const late = reservation ? null : lastReservationForPlate(norm);

  // Admin emergency override — explicit, reasoned, audited; not a normal path.
  if (method === 'OVERRIDE') {
    if (!actor || actor.role !== 'ADMIN') err(403, 'FORBIDDEN', 'Only an administrator can override the gate.', 'კარიბჭის გადაწერა მხოლოდ ადმინისტრატორს შეუძლია.');
    if (!overrideReason || overrideReason.trim().length < 5) err(400, 'REASON', 'An override reason is required.', 'საჭიროა გადაწერის მიზეზი.');
    const target = reservation || reservationForPlate(norm, t) || (lastReservationForPlate(norm)?.status === 'CONFIRMED' ? lastReservationForPlate(norm) : null);
    if (target) {
      const existing = get(`SELECT * FROM parking_sessions WHERE reservation_id=? AND status='ACTIVE'`, target.id);
      if (existing) return { decision: 'ALLOW', method, session: existing, reservation: getReservation(target.id), message: msg('Vehicle is already inside.', 'ავტომობილი უკვე შიგნითაა.') };
      return completeEntry(target, method, t, { confidence, imageRef, actor, reason: overrideReason, decision: 'ALLOW', record });
    }
    // no reservation at all: bind to nearest free bay, flag as override session
    const vehicle = get(`SELECT * FROM vehicles WHERE normalized_plate=?`, norm);
    const space = all(`SELECT * FROM spaces WHERE base_status='AVAILABLE' AND kind='GENERAL'`).find(s => !get(`SELECT id FROM parking_sessions WHERE space_id=? AND status='ACTIVE'`, s.id) && !conflictsForSpace(s.id, t, t + HOUR).length);
    if (!space) { record('DENY', 'RB-25:no space for override'); return { decision: 'DENY', rule: 'RB-25', message: msg('No free space for an override entry.', 'გადაწერისთვის თავისუფალი ადგილი არ არის.') }; }
    const r = run(`INSERT INTO reservations(code,user_id,vehicle_id,space_id,arrival_ts,departure_ts,status,category,source,quoted_total,quote_json,tariff_snapshot,notes,created_at,checked_in_at)
      VALUES(?,?,?,?,?,?,'CHECKED_IN','guest','ADMIN_OVERRIDE',0,'{}','{}',?,?,?)`,
      'OV-' + Math.random().toString(36).slice(2, 7).toUpperCase(), vehicle?.user_id || actor.id, vehicle?.id || 1, space.id, t, t + 2 * HOUR,
      `Emergency override by ${actor.name}: ${overrideReason}`, t, t);
    const rid = Number(r.lastInsertRowid);
    return completeEntry(getReservation(rid), 'OVERRIDE', t, { confidence, imageRef, actor, reason: overrideReason, decision: 'ALLOW_OVERRIDE', record });
  }

  const plateOnReservation = reservation?.normalized_plate || null;
  const space = reservation ? getSpace(reservation.space_id) : null;
  const spaceOccupied = space ? !!get(`SELECT id FROM parking_sessions WHERE space_id=? AND status='ACTIVE'`, space.id) : false;
  const verdict = evaluate('entry', {
    plate: fmt, confidence, method, cfg, reservation, vehicle: null, plateOnReservation,
    space: space ? { ...space } : { base_status: 'OUT_OF_SERVICE', kind: 'GENERAL' }, spaceOccupied, now: t,
  });

  if (verdict.decision === 'DENY') {
    // enrich explanations for terminal reservations
    let extra = {};
    if (!reservation && late) {
      extra = { prior_reservation: { code: late.code, status: late.status, arrival_ts: late.arrival_ts } };
      if (['NO_SHOW', 'EXPIRED'].includes(late.status)) extra.hint = msg('The reservation expired after the grace period and the space was released.', 'ჯავშნის ვადა მადლობის პერიოდის შემდეგ ამოიწურა და ადგილი გათავისუფლდა.');
      if (late.status === 'CANCELLED') extra.hint = msg('This reservation was cancelled.', 'ეს ჯავშანი გაუქმებულია.');
    }
    if (verdict.rule === 'RB-23' && String(verdict.detail).startsWith('early')) extra.hint = msg('Arrival is earlier than the allowed window. Modify the reservation start time or wait.', 'მისვლა დაშვებულ ფანჯარაზე ადრეა. შეცვალეთ ჯავშნის დაწყება ან დაელოდეთ.');
    if (verdict.rule === 'RB-25') audit(actor, 'SPACE_ANOMALY_ALERT', 'space', space?.code, { plate: fmt, reservation: reservation?.code });
    record(verdict.decision === 'DENY' ? 'DENY' : verdict.decision, `${verdict.rule}:${verdict.detail}`, { reservation_id: reservation?.id });
    return { decision: 'DENY', rule: verdict.rule, stage: verdict.stage, detail: verdict.detail, message: verdict.message, trace: verdict.trace, ...extra };
  }
  if (verdict.decision === 'REQUIRE_SECONDARY' || verdict.decision === 'REQUIRE_MANUAL') {
    record(verdict.decision, `${verdict.rule}:${verdict.detail}`, { reservation_id: reservation?.id });
    return { decision: verdict.decision, rule: verdict.rule, detail: verdict.detail, message: verdict.message, trace: verdict.trace,
      recommendation: verdict.decision === 'REQUIRE_SECONDARY' ? 'QR' : 'MANUAL', reservationCode: reservation?.code };
  }
  return completeEntry(reservation, method, t, { confidence, imageRef, actor, decision: 'ALLOW', record });
}

function completeEntry(reservation, method, t, { confidence, imageRef, actor, reason = null, decision, record }) {
  return tx(() => {
    const existing = get(`SELECT * FROM parking_sessions WHERE reservation_id=? AND status='ACTIVE'`, reservation.id);
    if (existing) return { decision: 'ALLOW', method, session: existing, reservation: getReservation(reservation.id), message: msg('Vehicle is already inside.', 'ავტომობილი უკვე შიგნითაა.') };
    run(`UPDATE reservations SET status='CHECKED_IN', checked_in_at=? WHERE id=?`, t, reservation.id);
    const snap = JSON.parse(reservation.tariff_snapshot || '{}');
    const s = run(`INSERT INTO parking_sessions(reservation_id,vehicle_id,space_id,entry_ts,planned_departure,status,entry_method,entry_confidence,override_reason) VALUES(?,?,?,?,?,'ACTIVE',?,?,?)`,
      reservation.id, reservation.vehicle_id, reservation.space_id, t, reservation.departure_ts, method, confidence, reason);
    const sid = Number(s.lastInsertRowid);
    const rec = record(decision, 'ALLOW', { reservation_id: reservation.id, session_id: sid });
    const route = search.astar(lotGraph(), search.GATE.id, `bay:${reservation.space_code}`);
    audit(actor, decision === 'ALLOW_OVERRIDE' ? 'GATE_OVERRIDE' : 'GATE_OPEN', 'session', sid, { reservation: reservation.code, space: reservation.space_code, method, confidence, reason });
    return {
      decision: 'ALLOW', method, gate: { open: true, closeAfterSeconds: configNum('gate_open_seconds', 8), simulated: true },
      session: get(`SELECT * FROM parking_sessions WHERE id=?`, sid), reservation: getReservation(reservation.id),
      route, space: { code: reservation.space_code, kind: reservation.space_kind },
      message: msg('Reservation verified. Gate authorised (simulated).', 'ჯავშანი დადასტურდა. კარიბჭე გაიღო (სიმულაცია).'),
      cameraEventId: rec.id,
    };
  });
}

/* ================================================================== EXIT */
export function gateExit({ plate, paymentOutcome = 'success', actor = null }) {
  housekeeping();
  const t = now();
  const norm = normPlate(plate);
  const session = get(`SELECT ps.*, r.code AS reservation_code, r.category, r.departure_ts AS res_departure, r.user_id, s.code AS space_code, s.kind AS space_kind, s.charger_status, v.normalized_plate
    FROM parking_sessions ps JOIN reservations r ON r.id=ps.reservation_id JOIN spaces s ON s.id=ps.space_id JOIN vehicles v ON v.id=ps.vehicle_id
    WHERE ps.status='ACTIVE' AND v.normalized_plate=?`, norm);
  if (!session) {
    run(`INSERT INTO gate_events(direction,plate,decision,reason,created_at) VALUES('EXIT',?,'DENY','NO_ACTIVE_SESSION',?)`, plateFormat(norm), t);
    return { decision: 'DENY', reason: 'NO_ACTIVE_SESSION', message: msg('No active parking session for this vehicle.', 'ამ ავტომობილს აქტიური სესია არ აქვს.') };
  }
  return closeSession(session, t, paymentOutcome, actor);
}

export function closeSession(session, t, paymentOutcome, actor) {
  return tx(() => {
    const reservation = getReservation(session.reservation_id);
    const snapshot = JSON.parse(reservation.tariff_snapshot || '{}');
    const snapCfg = snapshot.tariff ? snapshot : null;
    const origDeparture = reservation.departure_ts;      // includes approved extensions
    const exts = all(`SELECT * FROM extensions WHERE reservation_id=? AND status='APPROVED' ORDER BY id`, reservation.id);
    const baseDeparture = exts.length ? exts[0].old_departure : origDeparture;
    const cfg = pricing.tariffConfig();

    // 1) original locked interval, priced with the tariff snapshot taken at booking
    const originalEnd = Math.min(t, baseDeparture);
    const qBase = originalEnd > session.entry_ts
      ? pricing.quote({ category: reservation.category, from: session.entry_ts, to: originalEnd, evMinutes: session.space_kind === 'EV' ? (originalEnd - session.entry_ts) / MIN : 0, occupancyPct: snapshot.demandMultiplierBp ? 0 : 0 }, snapCfg)
      : { rawTotalTetri: 0, evCostTetri: 0, totalTetri: 0, lines: [], minutes: 0 };
    // 2) approved extensions at the tariff quoted at approval time
    let raw = qBase.rawTotalTetri;
    const parts = [{ kind: 'base', from: session.entry_ts, to: originalEnd, tetri: qBase.totalTetri, raw: qBase.rawTotalTetri, lines: qBase.lines }];
    for (const e of exts) {
      const q = JSON.parse(e.quote_json || '{}');
      const seg = q.quote;
      if (!seg) continue;
      const end = Math.min(t, e.new_departure);
      const frac = Math.max(0, (end - e.old_departure) / Math.max(1, e.new_departure - e.old_departure));
      const partRaw = Math.round(seg.rawTotalTetri * frac);
      raw += partRaw;
      parts.push({ kind: 'extension', from: e.old_departure, to: end, tetri: Math.round(seg.totalTetri * frac), raw: partRaw, lines: seg.lines });
    }
    // 3) overstay beyond the last approved departure, at the current tariff
    const lastEnd = origDeparture;
    let overstayRaw = 0, qOver = null;
    if (t > lastEnd) {
      qOver = pricing.quote({ category: reservation.category, from: lastEnd, to: t, evMinutes: session.space_kind === 'EV' ? (t - lastEnd) / MIN : 0, occupancyPct: occupancyNow() / 39 * 100 });
      overstayRaw = qOver.rawTotalTetri;
      parts.push({ kind: 'overstay', from: lastEnd, to: t, tetri: qOver.totalTetri, raw: overstayRaw, lines: qOver.lines });
    }
    const cap = cfg.cap;
    const rawTotal = raw + overstayRaw;
    let total = Math.min(cap, rawTotal);
    const actualMin = Math.round((t - session.entry_ts) / MIN);
    // minimum billable stay (configurable; 0 disables it) — applied only to a plain, unextended stay
    const minB = configNum('min_billing_minutes', 15);
    let minApplied = false;
    if (minB > 0 && actualMin < minB && !exts.length && !(t > lastEnd)) {
      const qMin = pricing.quote({ category: reservation.category, from: session.entry_ts, to: session.entry_ts + minB * MIN, evMinutes: session.space_kind === 'EV' ? minB : 0 }, snapCfg);
      const minTotal = Math.min(cap, qMin.rawTotalTetri);
      if (minTotal > total) { total = minTotal; minApplied = true; parts.push({ kind: 'minimum', from: session.entry_ts, to: session.entry_ts + minB * MIN, tetri: total, raw: qMin.rawTotalTetri, lines: qMin.lines }); }
    }
    const evTotal = (qBase.evCostTetri || 0) + exts.reduce((a, e) => a + ((JSON.parse(e.quote_json || '{}').quote?.evCostTetri) || 0), 0) + (qOver?.evCostTetri || 0);
    const price = {
      totalTetri: total, rawTotalTetri: rawTotal, capTetri: cap, capApplied: rawTotal > cap, evTetri: evTotal,
      durationMin: actualMin, billedMin: minApplied ? minB : actualMin, minApplied, minBillingMinutes: minB,
      parts, overstay: t > lastEnd, rateLocked: snapshot.rateTetri ?? null,
    };
    const payStatus = paymentOutcome === 'fail' ? 'UNPAID' : 'PAID_SIMULATED';
    run(`UPDATE parking_sessions SET exit_ts=?, status=?, amount_due=?, amount_paid=?, payment_status=?, price_json=?, overstay=? WHERE id=?`,
      t, paymentOutcome === 'fail' ? 'CLOSED_UNPAID' : 'CLOSED', total, paymentOutcome === 'fail' ? 0 : total, payStatus, JSON.stringify(price), t > lastEnd ? 1 : 0, session.id);
    run(`INSERT INTO payments(session_id,reservation_id,amount_tetri,method,status,reference,created_at) VALUES(?,?,?,?,?,?,?)`,
      session.id, reservation.id, total, 'SIMULATED_POS', paymentOutcome === 'fail' ? 'FAILED' : 'PAID_SIMULATED', 'SIM-' + token(5), t);
    run(`UPDATE reservations SET status='COMPLETED', closed_at=? WHERE id=?`, t, reservation.id);
    if (paymentOutcome === 'fail') {
      run(`UPDATE users SET unpaid_balance_tetri = unpaid_balance_tetri + ? WHERE id=?`, total, reservation.user_id);
      audit(actor, 'PAYMENT_FAILED', 'session', session.id, { amount: total, reservation: reservation.code });
    }
    audit(actor, 'SESSION_CLOSED', 'session', session.id, { reservation: reservation.code, total, payment: payStatus, durationMin: price.durationMin, overstay: t > lastEnd });
    run(`INSERT INTO gate_events(direction,plate,decision,reason,session_id,created_at) VALUES('EXIT',?,'ALLOW','SESSION_CLOSED',?,?)`, session.normalized_plate, session.id, t);
    // space is released immediately (derived from the absence of an ACTIVE session), even for unpaid exits
    const offer = promoteWaitlist(session.space_id, t);
    return {
      decision: 'ALLOW', session: get(`SELECT * FROM parking_sessions WHERE id=?`, session.id), reservation: getReservation(reservation.id),
      price, payment: { status: payStatus, simulated: true, amountTetri: total, amountGel: (total / 100).toFixed(2) },
      spaceReleased: true, waitlistOffer: offer || null,
      message: paymentOutcome === 'fail'
        ? msg('Exit recorded. Payment failed and was booked as an unpaid balance; the space has been released.', 'გასვლა დაფიქსირდა. გადახდა ვერ შესრულდა და ჩაიწერა გადასახდელად; ადგილი გათავისუფლებულია.')
        : msg('Exit recorded, payment simulated and space released.', 'გასვლა დაფიქსირდა, გადახდა სიმულირებულ იქნა და ადგილი გათავისუფლდა.'),
    };
  });
}

export function settleUnpaid(user, sessionId) {
  const s = get(`SELECT * FROM parking_sessions WHERE id=?`, sessionId);
  if (!s) err(404, 'NOT_FOUND', 'Session not found.', 'სესია ვერ მოიძებნა.');
  const r = getReservation(s.reservation_id);
  if (r.user_id !== user.id && user.role !== 'ADMIN') err(403, 'FORBIDDEN', 'Not your session.', 'ეს თქვენი სესია არ არის.');
  return tx(() => {
    run(`INSERT INTO payments(session_id,reservation_id,amount_tetri,method,status,reference,created_at) VALUES(?,?,?,?,?,?,?)`, s.id, s.reservation_id, s.amount_due, 'SIMULATED_POS', 'PAID_SIMULATED', 'SIM-' + token(5), now());
    run(`UPDATE parking_sessions SET amount_paid=?, payment_status='PAID_SIMULATED' WHERE id=?`, s.amount_due, s.id);
    run(`UPDATE users SET unpaid_balance_tetri = MAX(0, unpaid_balance_tetri - ?) WHERE id=?`, s.amount_due, r.user_id);
    audit(user, 'UNPAID_SETTLED', 'session', s.id, { amount: s.amount_due });
    return { ok: true, user: publicUser(getUser(r.user_id)) };
  });
}

/* ============================================================== EVENTS / VIP */
export function createEvent(user, body) {
  requireRole(user, ['ORGANIZER', 'ADMIN']);
  const { title, startsAt, endsAt, attendees = 0, expectedVehicles = 0, vipRequired = 0, notes = null } = body;
  if (!title || !startsAt || !endsAt || endsAt <= startsAt) err(400, 'EVENT', 'Title, start and end are required.', 'საჭიროა სათაური, დაწყება და დასრულება.');
  return tx(() => {
    const r = run(`INSERT INTO events(title,organizer_id,starts_at,ends_at,attendees,expected_vehicles,vip_required,status,notes,created_at) VALUES(?,?,?,?,?,?,?,'PLANNED',?,?)`,
      title, user.id, ts(startsAt), ts(endsAt), attendees, expectedVehicles, vipRequired, notes, now());
    audit(user, 'EVENT_CREATE', 'event', r.lastInsertRowid, { title, attendees, expectedVehicles, vipRequired });
    return { event: get(`SELECT * FROM events WHERE id=?`, r.lastInsertRowid) };
  });
}

/** Capacity check for an event window: never removes confirmed reservations. */
export function eventCapacity(startsAt, endsAt, expectedVehicles) {
  const spaces = all(`SELECT * FROM spaces WHERE base_status='AVAILABLE'`);
  const free = [];
  for (const s of spaces) if (!conflictsForSpace(s.id, ts(startsAt), ts(endsAt)).length) free.push(s);
  const general = free.filter(s => s.kind === 'GENERAL' && !(s.vip_until && s.vip_until > ts(startsAt))).length;
  const ev = free.filter(s => s.kind === 'EV' && s.charger_status === 'OPERATIONAL').length;
  const acc = free.filter(s => s.kind === 'ACCESSIBLE').length;
  const allocatable = Math.min(expectedVehicles, general + ev);
  return { window: { startsAt: ts(startsAt), endsAt: ts(endsAt) }, available: free.length, general, ev, accessible: acc,
    allocatable, unaccommodated: Math.max(0, expectedVehicles - allocatable),
    confirmedProtected: get(`SELECT COUNT(*) c FROM reservations WHERE status IN ('CONFIRMED','CHECKED_IN') AND arrival_ts < ? AND departure_ts > ?`, ts(endsAt), ts(startsAt)).c };
}

/** Allocate event guest bays: PENDING holds for up to expectedVehicles, VIP designations if requested. */
export function allocateEvent(user, eventId, { vehicleCount = null } = {}) {
  requireRole(user, ['ORGANIZER', 'ADMIN']);
  return tx(() => {
    const ev = get(`SELECT * FROM events WHERE id=?`, eventId);
    if (!ev) err(404, 'NOT_FOUND', 'Event not found.', 'ღონისძიება ვერ მოიძებნა.');
    const want = Math.min(vehicleCount ?? ev.expected_vehicles, ev.expected_vehicles);
    const cap = eventCapacity(ev.starts_at, ev.ends_at, want);
    const guests = all(`SELECT * FROM event_guests WHERE event_id=?`, eventId);
    const held = get(`SELECT COUNT(*) c FROM reservations WHERE event_id=? AND status IN ('PENDING','CONFIRMED')`, eventId).c;
    const toAllocate = Math.max(0, Math.min(want, cap.allocatable) - held);
    const free = all(`SELECT * FROM spaces WHERE base_status='AVAILABLE'`).filter(s => (s.kind === 'GENERAL' || (s.kind === 'EV' && s.charger_status === 'OPERATIONAL'))
      && !conflictsForSpace(s.id, ev.starts_at, ev.ends_at).length && !(s.vip_until && s.vip_until > ev.starts_at))
      .sort((a, b) => (a.kind === b.kind ? a.code.localeCompare(b.code) : a.kind === 'GENERAL' ? -1 : 1));
    const created = [];
    for (let i = 0; i < toAllocate && i < free.length; i++) {
      const s = free[i];
      const g = guests[i] || null;
      const quote = { totalTetri: 0, note: 'Event hold — priced when the guest confirms or at exit' };
      const snapshot = pricing.snapshotFor('guest', occupancyPctFor(ev.starts_at), ev.starts_at, ev.ends_at);
      const veh = g?.plate ? get(`SELECT * FROM vehicles WHERE normalized_plate=?`, normPlate(g.plate)) : null;
      const poolUser = get(`SELECT id FROM users WHERE email='events@cu.edu.ge'`) || ev;
      const poolVeh = get(`SELECT id FROM vehicles WHERE normalized_plate='EVENTHOLD'`) || { id: 1 };
      const r = run(`INSERT INTO reservations(code,user_id,vehicle_id,space_id,arrival_ts,departure_ts,status,category,source,quoted_total,quote_json,tariff_snapshot,notes,created_at,event_id)
        VALUES(?,?,?,?,?,?,'PENDING','guest','EVENT',0,?,?,?,?,?)`,
        'EV-' + Math.random().toString(36).slice(2, 7).toUpperCase(), veh?.user_id || poolUser.id, veh?.id || poolVeh.id, s.id, ev.starts_at, ev.ends_at,
        JSON.stringify(quote), JSON.stringify(snapshot), `Event hold: ${ev.title}${g ? ' — ' + (g.name || g.plate) : ''}`, now(), ev.id);
      created.push({ reservationId: Number(r.lastInsertRowid), space: s.code });
      if (g) run(`UPDATE event_guests SET reservation_id=?, status='HELD' WHERE id=?`, r.lastInsertRowid, g.id);
    }
    // VIP designations: temporary flags on general bays, auto-released at event end
    const vip = [];
    if (ev.vip_required > 0) {
      const vips = all(`SELECT * FROM spaces WHERE base_status='AVAILABLE' AND kind='GENERAL'`).filter(s => !(s.vip_until && s.vip_until > ev.starts_at))
        .sort((a, b) => a.code.localeCompare(b.code));
      for (let i = 0; i < Math.min(ev.vip_required, vips.length); i++) {
        run(`UPDATE spaces SET vip_until=?, vip_note=?, updated_at=? WHERE id=?`, ev.ends_at, `VIP · ${ev.title}`, now(), vips[i].id);
        vip.push(vips[i].code);
      }
    }
    run(`UPDATE events SET status='ALLOCATED' WHERE id=?`, eventId);
    audit(user, 'EVENT_ALLOCATE', 'event', eventId, { allocated: created.length, vip, unaccommodated: Math.max(0, ev.expected_vehicles - (held + created.length)) });
    return { event: get(`SELECT * FROM events WHERE id=?`, eventId), allocated: created, vipDesignated: vip, capacity: cap,
      unaccommodated: Math.max(0, ev.expected_vehicles - (held + created.length)),
      message: cap.unaccommodated > 0
        ? msg(`${cap.unaccommodated} expected vehicles cannot be accommodated in this window.`, `ამ ფანჯარაში ${cap.unaccommodated} მოსალოდნელი ავტომობილი ვერ დაკმაყოფილდება.`)
        : msg('All expected vehicles accommodated.', 'ყველა მოსალოდნელი ავტომობილი დაკმაყოფილდა.') };
  });
}

export function designateVip(user, spaceCode, { note = null, until = null, reservationId = null } = {}) {
  requireRole(user, ['ADMIN']);
  const s = getSpaceByCode(spaceCode);
  if (!s) err(404, 'SPACE', 'Space not found.', 'ადგილი ვერ მოიძებნა.');
  if (s.kind !== 'GENERAL') err(400, 'VIP', 'VIP designation applies to general spaces only.', 'VIP აღნიშვნა მხოლოდ ზოგად ადგილს ეხება.');
  const t = now();
  const releaseAt = until ? ts(until) : t + configNum('vip_default_release_minutes', 60) * MIN * 4;
  return tx(() => {
    run(`UPDATE spaces SET vip_until=?, vip_note=?, vip_reservation_id=?, updated_at=? WHERE id=?`, releaseAt, note || 'VIP guest', reservationId, t, s.id);
    audit(user, 'VIP_DESIGNATE', 'space', spaceCode, { note, releaseAt, reservationId });
    return { space: s.code, vip: true, releaseAt, message: msg('Space temporarily designated VIP; it returns to the general pool at the release deadline.', 'ადგილი დროებით მოინიშნა VIP-ად; გათავისუფლების ვადის შემდეგ დაბრუნდება საერთო აუზში.') };
  });
}
export function releaseVip(user, spaceCode) {
  requireRole(user, ['ADMIN']);
  const s = getSpaceByCode(spaceCode);
  if (!s) err(404, 'SPACE', 'Space not found.', 'ადგილი ვერ მოიძებნა.');
  run(`UPDATE spaces SET vip_until=NULL, vip_note=NULL, vip_reservation_id=NULL, updated_at=? WHERE id=?`, now(), s.id);
  audit(user, 'VIP_RELEASE', 'space', spaceCode, {});
  return { ok: true };
}

/* =============================================================== ADMIN / ADMIN OPS */
export function setSpaceStatus(user, spaceCode, { baseStatus = null, chargerStatus = null }) {
  requireRole(user, ['ADMIN']);
  const s = getSpaceByCode(spaceCode);
  if (!s) err(404, 'SPACE', 'Space not found.', 'ადგილი ვერ მოიძებნა.');
  if (baseStatus && !['AVAILABLE', 'OUT_OF_SERVICE'].includes(baseStatus)) err(400, 'SPACE', 'Invalid space status.', 'არასწორი სტატუსი.');
  if (chargerStatus && !['NONE', 'OPERATIONAL', 'FAULT'].includes(chargerStatus)) err(400, 'SPACE', 'Invalid charger status.', 'არასწორი დამტენის სტატუსი.');
  run(`UPDATE spaces SET base_status=COALESCE(?,base_status), charger_status=COALESCE(?,charger_status), updated_at=? WHERE id=?`, baseStatus, chargerStatus, now(), s.id);
  audit(user, 'SPACE_UPDATE', 'space', spaceCode, { baseStatus, chargerStatus });
  return { space: getSpaceByCode(spaceCode) };
}

export function updateTariff(user, category, hourlyRateTetri) {
  requireRole(user, ['ADMIN']);
  const rate = Number(hourlyRateTetri);
  if (!Number.isFinite(rate) || rate < 0 || rate > 5000) err(400, 'TARIFF', 'Rate out of range.', 'ტარიფი დიაპაზონგარეთაა.');
  if (!get(`SELECT category FROM tariffs WHERE category=?`, category)) err(404, 'TARIFF', 'Category not found.', 'კატეგორია ვერ მოიძებნა.');
  run(`UPDATE tariffs SET hourly_rate_tetri=? WHERE category=?`, Math.round(rate), category);
  audit(user, 'TARIFF_UPDATE', 'tariff', category, { hourlyRateTetri: Math.round(rate) });
  return { tariffs: pricing.tariffConfig().rates };
}
export function updatePeriod(user, id, { multiplierBp, startMin, endMin, active }) {
  requireRole(user, ['ADMIN']);
  const p = get(`SELECT * FROM tariff_periods WHERE id=?`, id);
  if (!p) err(404, 'PERIOD', 'Period not found.', 'პერიოდი ვერ მოიძებნა.');
  run(`UPDATE tariff_periods SET multiplier_bp=COALESCE(?,multiplier_bp), start_min=COALESCE(?,start_min), end_min=COALESCE(?,end_min), active=COALESCE(?,active) WHERE id=?`,
    multiplierBp != null ? Math.round(multiplierBp) : null, startMin != null ? Math.round(startMin) : null, endMin != null ? Math.round(endMin) : null, active == null ? null : (active ? 1 : 0), id);
  audit(user, 'TARIFF_PERIOD_UPDATE', 'tariff_period', id, { multiplierBp, startMin, endMin, active });
  return { periods: all(`SELECT * FROM tariff_periods ORDER BY start_min`) };
}
export function updateBand(user, id, { multiplierBp, minPct, maxPct }) {
  requireRole(user, ['ADMIN']);
  run(`UPDATE demand_bands SET multiplier_bp=COALESCE(?,multiplier_bp), min_pct=COALESCE(?,min_pct), max_pct=COALESCE(?,max_pct) WHERE id=?`,
    multiplierBp != null ? Math.round(multiplierBp) : null, minPct != null ? Math.round(minPct) : null, maxPct != null ? Math.round(maxPct) : null, id);
  audit(user, 'DEMAND_BAND_UPDATE', 'demand_band', id, { multiplierBp, minPct, maxPct });
  return { bands: all(`SELECT * FROM demand_bands ORDER BY min_pct`) };
}
export function updateSettings(user, patch) {
  requireRole(user, ['ADMIN']);
  const allowed = ['grace_minutes', 'early_window_minutes', 'max_price_tetri', 'ev_charge_tetri_per_hour', 'waitlist_offer_minutes',
    'block_unpaid_users', 'reservation_horizon_days', 'min_reservation_minutes', 'max_reservation_hours', 'anpr_auto_threshold',
    'anpr_secondary_threshold', 'w1_utilization', 'w2_fairness', 'w3_waiting', 'w4_conflicts', 'extend_demand_limit_pct', 'gate_open_seconds', 'min_billing_minutes'];
  const applied = {};
  for (const [k, v] of Object.entries(patch || {})) if (allowed.includes(k)) { setConfig(k, v); applied[k] = v; }
  audit(user, 'SETTINGS_UPDATE', 'config', 'settings', applied);
  return { settings: settingsView() };
}
export function settingsView() {
  return Object.fromEntries(['grace_minutes', 'early_window_minutes', 'max_price_tetri', 'ev_charge_tetri_per_hour', 'waitlist_offer_minutes',
    'block_unpaid_users', 'reservation_horizon_days', 'min_reservation_minutes', 'max_reservation_hours', 'anpr_auto_threshold',
    'anpr_secondary_threshold', 'w1_utilization', 'w2_fairness', 'w3_waiting', 'w4_conflicts', 'extend_demand_limit_pct', 'gate_open_seconds', 'min_billing_minutes', 'demo_mode']
    .map(k => [k, config(k, null)]));
}

/* ================================================================== DASHBOARD */
export function dashboard(user = null) {
  housekeeping();
  const t = now();
  const spaces = decorateSpaces(t);
  const count = (st) => spaces.filter(s => s.status === st).length;
  const byKind = (k) => spaces.filter(s => s.kind === k);
  const stats = {
    total: spaces.length, available: count('AVAILABLE'), occupied: count('OCCUPIED'), reserved: count('RESERVED'), outOfService: count('OUT_OF_SERVICE'),
    vip: spaces.filter(s => s.vip).length,
    ev: { total: byKind('EV').length, free: byKind('EV').filter(s => s.status === 'AVAILABLE' && s.charging_ok).length, fault: byKind('EV').filter(s => !s.charging_ok).length },
    accessible: { total: byKind('ACCESSIBLE').length, free: byKind('ACCESSIBLE').filter(s => s.status === 'AVAILABLE').length },
    general: { total: byKind('GENERAL').length, free: byKind('GENERAL').filter(s => s.status === 'AVAILABLE' && !s.vip).length },
    occupancyPct: +(spaces.filter(s => s.status === 'OCCUPIED').length / spaces.length * 100).toFixed(1),
    pressurePct: +(((spaces.filter(s => s.status === 'OCCUPIED' || s.status === 'RESERVED').length) / spaces.length) * 100).toFixed(1),
    clock: t, demoMode: true, simulated: { gate: true, payment: true, anpr: true, cameras: true },
  };
  const forecast = ml.forecastOccupancy({ dow: new Date(t).getDay(), hour: new Date(t).getHours(), curMin: new Date(t).getMinutes(), isSemester: semesterNow(t), isEvent: !!eventAt(t), curOcc: stats.pressurePct / 100 * 39 });
  const band = unc.forecastBand(forecast.p60, forecast.rmse);
  const today = new Date(t); today.setHours(0, 0, 0, 0);
  const dayStart = today.getTime(), dayEnd = dayStart + DAY;
  const todayRes = get(`SELECT COUNT(*) c FROM reservations WHERE created_at>=? AND created_at<?`, dayStart, dayEnd).c;
  const noShows = get(`SELECT COUNT(*) c FROM reservations WHERE status='NO_SHOW' AND arrival_ts>=? AND arrival_ts<?`, dayStart, dayEnd).c;
  const revenue = get(`SELECT COALESCE(SUM(amount_paid),0) s FROM parking_sessions WHERE status='CLOSED' AND exit_ts>=? AND exit_ts<?`, dayStart, dayEnd).s;
  const activeSessions = all(`SELECT ps.*, s.code AS space_code, v.plate, u.name AS user_name, r.departure_ts FROM parking_sessions ps JOIN spaces s ON s.id=ps.space_id JOIN vehicles v ON v.id=ps.vehicle_id JOIN reservations r ON r.id=ps.reservation_id JOIN users u ON u.id=r.user_id WHERE ps.status='ACTIVE' ORDER BY ps.entry_ts DESC`);
  const upcoming = all(`SELECT r.*, s.code AS space_code, v.plate, u.name AS user_name FROM reservations r JOIN spaces s ON s.id=r.space_id JOIN vehicles v ON v.id=r.vehicle_id JOIN users u ON u.id=r.user_id WHERE r.status IN ('CONFIRMED','PENDING') AND r.departure_ts > ? ORDER BY r.arrival_ts LIMIT 30`, t);
  const recentGate = all(`SELECT * FROM gate_events ORDER BY id DESC LIMIT 25`);
  const recentCam = all(`SELECT * FROM camera_events ORDER BY id DESC LIMIT 25`);
  const recentAudit = user?.role === 'ADMIN' ? all(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT 40`) : [];
  const events = all(`SELECT * FROM events ORDER BY starts_at`);
  const myRes = user ? all(`SELECT r.*, s.code AS space_code, s.kind AS space_kind, v.plate FROM reservations r JOIN spaces s ON s.id=r.space_id JOIN vehicles v ON v.id=r.vehicle_id WHERE r.user_id=? ORDER BY r.arrival_ts DESC LIMIT 25`, user.id) : [];
  const myWaitlist = user ? all(`SELECT w.*, v.plate FROM waitlist w JOIN vehicles v ON v.id=w.vehicle_id WHERE w.user_id=? AND w.status IN ('WAITING','OFFERED') ORDER BY w.created_at`, user.id) : [];
  const myOffers = user ? myWaitlist.filter(w => w.status === 'OFFERED').map(w => ({ ...w, reservation: getReservation(w.offered_reservation_id) })) : [];
  return {
    stats, spaces, forecast: { ...forecast, band, pct: forecast.pct60, confidence: band.confidence },
    today: { reservations: todayRes, noShows, revenueTetri: revenue, activeSessions: activeSessions.length },
    activeSessions, upcoming, recentGate, recentCamera: recentCam, audit: recentAudit, events,
    myReservations: myRes, myWaitlist, myOffers,
    myVehicles: user ? all(`SELECT * FROM vehicles WHERE user_id=? ORDER BY id`, user.id) : [],
    tariffs: pricing.tariffConfig(), settings: settingsView(), config: { graceMinutes: configNum('grace_minutes', 15) },
    waitlist: user?.role === 'ADMIN' ? listWaitlist() : [],
  };
}

export function spacesWithSession(t = now()) { return decorateSpaces(t); }

/* ------------------------------------------------------------- analytics */
export function analytics() {
  const t = now();
  const dayStart = new Date(t); dayStart.setHours(0, 0, 0, 0);
  const since = dayStart.getTime() - 13 * DAY;
  const sessions = all(`SELECT * FROM parking_sessions WHERE entry_ts>=?`, since);
  const byDay = {}, byHour = new Array(24).fill(0), byCategory = { parking: 0, revenue: 0 };
  for (const s of sessions) {
    const d = new Date(s.entry_ts); const key = d.toISOString().slice(0, 10);
    byDay[key] = (byDay[key] || 0) + 1; byHour[d.getHours()]++;
  }
  const revenue = get(`SELECT COALESCE(SUM(amount_paid),0) s FROM parking_sessions WHERE entry_ts>=?`, since).s;
  const res = all(`SELECT r.*, s.kind AS space_kind FROM reservations r JOIN spaces s ON s.id=r.space_id WHERE r.created_at>=?`, since);
  const statusCounts = {}; const catCounts = {};
  for (const r of res) { statusCounts[r.status] = (statusCounts[r.status] || 0) + 1; catCounts[r.category] = (catCounts[r.category] || 0) + 1; }
  const total = res.length || 1;
  const avgDuration = sessions.filter(s => s.exit_ts).reduce((a, s) => a + (s.exit_ts - s.entry_ts), 0) / Math.max(1, sessions.filter(s => s.exit_ts).length) / MIN;
  const util = res.length ? sessions.length / (14 * 39) : 0;
  return {
    windowDays: 14, sessions: sessions.length, revenueTetri: revenue, avgDurationMin: Math.round(avgDuration || 0),
    noShowRate: +((statusCounts.NO_SHOW || 0) / total).toFixed(3), statusCounts, categoryMix: catCounts,
    byDay: Object.entries(byDay).sort(), byHour, utilizationPct: +(util * 100).toFixed(1),
    tariffCapHits: get(`SELECT COUNT(*) c FROM parking_sessions WHERE payment_status IN ('PAID_SIMULATED','UNPAID') AND amount_due = ?`, configNum('max_price_tetri', 800)).c,
    ai: { ml: ml.metrics(), trainedAt: ml.ensureModel().trainedAt },
  };
}

/* ==================================================================== AI API fns */
export function aiSearch(spaceCode, from = null, to = null) {
  const graph = lotGraph();
  const route = search.routeFromGate(graph, spaceCode);
  const bfs = search.bfsNearest(graph, (code) => code === spaceCode);
  const spaces = all(`SELECT * FROM spaces`);
  const compatibleNow = spaces.filter(s => s.base_status === 'AVAILABLE' && !(s.vip_until && s.vip_until > now()) &&
    (from && to ? !conflictsForSpace(s.id, ts(from), ts(to)).length : spaceDerived(s) === 'AVAILABLE'));
  const nearest = search.bfsNearest(graph, (code) => compatibleNow.some(s => s.code === code));
  return { target: spaceCode, astar: route, bfs, bfsExplored: bfs.explored, astarExpanded: route.expanded, nearestAvailable: nearest.found ? { code: nearest.code, distance: nearest.distance } : null, layout: search.lotLayout(spaces) };
}

export function aiKnowledgeCheck({ goal = 'reserve', ...ctx }) {
  return { catalog: ruleCatalog(), decision: null, note: 'Use POST /api/ai/knowledge/evaluate for a concrete trace.' };
}

export function aiUncertainty(input) {
  const plate = unc.platePosterior(input);
  const noShow = unc.noShowProbability({ category: input.category || 'student', hoursToLecture: input.hoursToLecture ?? 0.5, pastNoShows: input.pastNoShows ?? 0, leadTimeH: input.leadTimeH ?? 4, dow: new Date().getDay(), isEvent: false });
  return { plate, noShow };
}

/** Batch allocation demo: pending requests competing for the bays free in a window. */
export function aiOptimize({ from, to, requests = null }) {
  from = ts(from) || now(); to = ts(to) || from + 2 * HOUR;
  const spaces = all(`SELECT * FROM spaces WHERE base_status='AVAILABLE'`);
  const free = spaces.filter(s => !conflictsForSpace(s.id, from, to).length);
  const graph = lotGraph();
  const dist = new Map(spaces.map(s => [s.code, search.astar(graph, search.GATE.id, `bay:${s.code}`).distance ?? 99]));
  const reqs = (requests && requests.length ? requests : [
    { id: 'req-1', category: 'student', waitMin: 12, kinds: ['GENERAL'] }, { id: 'req-2', category: 'student', waitMin: 4, kinds: ['GENERAL'] },
    { id: 'req-3', category: 'student', waitMin: 25, kinds: ['GENERAL'] }, { id: 'req-4', category: 'professor', waitMin: 0, kinds: ['GENERAL'] },
    { id: 'req-5', category: 'guest', waitMin: 30, kinds: ['GENERAL'] }, { id: 'req-6', category: 'staff', waitMin: 8, kinds: ['GENERAL'] },
    { id: 'req-7', category: 'student', waitMin: 18, kinds: ['EV'] }, { id: 'req-8', category: 'guest', waitMin: 22, kinds: ['ACCESSIBLE', 'GENERAL'] },
  ]).map((r, i) => ({
    ...r, id: r.id || `req-${i + 1}`, arrival: from + (r.waitMin || 0) * MIN,
    feasible: free.filter(s => (r.kinds || ['GENERAL']).includes(s.kind) && (s.kind !== 'EV' || (r.ev || r.kinds.includes('EV'))))
      .map(s => ({ code: s.code, distance: dist.get(s.code) })),
  }));
  const weights = { utilization: configNum('w1_utilization', 40), fairness: configNum('w2_fairness', 25), waiting: configNum('w3_waiting', 20), conflicts: configNum('w4_conflicts', 15) };
  const result = opt.optimize(reqs, free, weights);
  return { window: { from, to }, freeSpaces: free.length, requestCount: reqs.length, requests: reqs, ...result, weights };
}

export function aiMlForecast({ ref = null } = {}) {
  const t = ref ? ts(ref) : now();
  const d = new Date(t);
  const cur = occupancyNow(t);
  const f = ml.forecastOccupancy({ dow: d.getDay(), hour: d.getHours(), curMin: d.getMinutes(), isSemester: semesterNow(t), isEvent: !!eventAt(t), curOcc: cur });
  const band30 = unc.forecastBand(f.p30, f.rmse), band60 = unc.forecastBand(f.p60, f.rmse), band120 = unc.forecastBand(f.p120, f.rmse);
  const curve = [];
  for (let h = 0; h <= 12; h++) {
    const tt = t + h * HOUR; const dd = new Date(tt);
    const fc = ml.forecastOccupancy({ dow: dd.getDay(), hour: dd.getHours(), isSemester: semesterNow(tt), isEvent: !!eventAt(tt), curOcc: cur });
    curve.push({ ts: tt, hour: dd.getHours(), label: String(dd.getHours()).padStart(2, '0') + ':00', pct: h === 0 ? cur / 39 * 100 : fc.pct60, pct60: fc.pct60, band: unc.forecastBand(h === 0 ? cur : fc.p60, f.rmse), confidence: unc.forecastBand(h === 0 ? cur : fc.p60, f.rmse).confidence });
  }
  const departures = {
    next30: get(`SELECT COUNT(*) c FROM reservations WHERE status='CHECKED_IN' AND departure_ts BETWEEN ? AND ?`, t, t + 30 * MIN).c,
    next60: get(`SELECT COUNT(*) c FROM reservations WHERE status='CHECKED_IN' AND departure_ts BETWEEN ? AND ?`, t, t + 60 * MIN).c,
    active: get(`SELECT COUNT(*) c FROM parking_sessions WHERE status='ACTIVE'`).c,
  };
  const durations = ['student', 'staff', 'professor', 'guest'].map(c => ({ category: c, expectedMin: ml.predictDuration({ category: c, hour: d.getHours(), minute: d.getMinutes(), dow: d.getDay(), hoursToLecture: 1 }) }));
  const demandEvent = eventAt(t);
  return { now: t, current: { occupied: cur, pct: +(cur / 39 * 100).toFixed(1) }, ...f, bands: { b30: band30, b60: band60, b120: band120 }, curve, departures, durations,
    event: demandEvent ? { title: demandEvent.title, expectedVehicles: demandEvent.expected_vehicles, attendees: demandEvent.attendees } : null,
    lectureTimes: mlp(t), metrics: ml.metrics(), model: 'GBDT + logistic regression' };
}
function mlp(t) { return [540, 675, 810, 945, 1080, 1205].map(m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`); }

export function aiOptimizePreviewFromWaitlist() { return listWaitlist().filter(w => w.status === 'WAITING'); }

export { explain };
