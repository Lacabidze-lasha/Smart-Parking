// Smart Parking — HTTP server (port 8000): JSON API + static SPA.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as db from './lib/db.mjs';
import { all, get, run, now, config, configNum, setConfig, HOUR, MIN, DAY, DAY as D } from './lib/db.mjs';
import * as svc from './lib/service.mjs';
import * as pricing from './lib/pricing.mjs';
import * as kb from './lib/kb.mjs';
import * as ml from './lib/ai/ml.mjs';
import * as unc from './lib/ai/uncertainty.mjs';
import * as nlp from './lib/ai/nlp.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8000);
const PUBLIC = resolve(__dirname, 'public');

db.seed();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

const json = (res, status, body) => { const s = JSON.stringify(body); res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(s); };
const readBody = (req) => new Promise((resolveB) => {
  let data = ''; req.on('data', c => { data += c; if (data.length > 2_000_000) req.destroy(); });
  req.on('end', () => { try { resolveB(data ? JSON.parse(data) : {}); } catch { resolveB({}); } });
});

function auth(req) {
  const h = req.headers.authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : req.headers['x-token'];
  return svc.userFromToken(t);
}

/* ------------------------------------------------------- NLP assistant */
function assistant(user, text) {
  const p = nlp.parse(text, now());
  const reply = { en: '', ka: '' };
  const out = { parse: p, action: null, reply };
  const t = now();
  const rls = { en: 'I did not understand that request. Try: “reserve a space today 13:00–16:00”, “how many spaces are free?”, “how much will parking cost?”, “why was I rejected?”, “extend my parking by 1 hour”.',
    ka: 'მოთხოვნა ვერ გავიგე. სცადეთ: „დამიჯავშნე ადგილი დღეს 13:00-დან 16:00-მდე“, „რამდენი ადგილია თავისუფალი?“, „რამდენი ღირს პარკირება?“, „რატომ უარმყოფილვარ?“, „გააგრძელე 1 საათით“.'
  };
  const stats = () => {
    const d = svc.dashboard(null).stats;
    reply.en = `Right now ${d.available} of ${d.total} spaces are free (${d.occupied} occupied, ${d.reserved} reserved). EV chargers available: ${d.ev.free}/${d.ev.total}, accessible: ${d.accessible.free}/${d.accessible.total}.`;
    reply.ka = `ახლა ${d.total}-დან ${d.available} ადგილი თავისუფალია (${d.occupied} დაკავებული, ${d.reserved} დაჯავშნილი). ელექტრო დამტენებით: ${d.ev.free}/${d.ev.total}, ადაპტირებული: ${d.accessible.free}/${d.accessible.total}.`;
    return d;
  };
  const myVehicle = () => {
    const vs = all(`SELECT * FROM vehicles WHERE user_id=?`, user.id);
    if (!vs.length) return null;
    if (p.slots.vehicleType === 'electric') return vs.find(v => v.is_ev) || null;
    return vs.find(v => !v.is_ev) || vs[0];
  };
  try {
    switch (p.intent) {
      case 'availability': out.action = { type: 'dashboard', stats: stats() }; break;
      case 'help':
        reply.en = 'I can: check availability, quote a price, reserve a space, extend or cancel my reservation, and explain a gate rejection.';
        reply.ka = 'შემიძლია: თავისუფალი ადგილების შემოწმება, ფასის დათვლა, ადგილის დაჯავშნა, ჯავშნის გაგრძელება/გაუქმება და უარის მიზეზის ახსნა.';
        out.action = { type: 'help' }; break;
      case 'price': {
        const from = p.slots.from || Math.ceil(t / (15 * MIN)) * 15 * MIN;
        const to = p.slots.to || from + (p.slots.durationMin || 120) * MIN;
        const v = myVehicle();
        if (!v) { reply.en = 'Register a vehicle first, then I can quote your tariff.'; reply.ka = 'ჯერ დაარეგისტრირეთ ავტომობილი, შემდეგ შევძლებ ტარიფის დათვლას.'; out.action = { type: 'need_vehicle' }; break; }
        const pv = svc.previewReservation(user, { vehicleId: v.id, from, to });
        out.action = { type: 'quote', preview: pv };
        reply.en = `Estimated price for ${v.plate}: ${(pv.quote.totalTetri / 100).toFixed(2)} GEL for ${pv.quote.minutes} minutes (${pv.quote.category} rate ${(pv.quote.rateTetriPerHour / 100).toFixed(2)} GEL/h, demand ×${(pv.quote.demandMultiplierBp / 10000).toFixed(2)}, ceiling 8.00 GEL).`;
        reply.ka = `სავარაუდო ფასი ${v.plate}-სთვის: ${(pv.quote.totalTetri / 100).toFixed(2)} GEL ${pv.quote.minutes} წუთზე (ტარიფი ${(pv.quote.rateTetriPerHour / 100).toFixed(2)} GEL/სთ, მოთხოვნის კოეფიციენტი ×${(pv.quote.demandMultiplierBp / 10000).toFixed(2)}, ჭერი 8.00 GEL).`;
        break;
      }
      case 'create_reservation': {
        const v = myVehicle();
        if (!v) { reply.en = 'You have no vehicle registered.'; reply.ka = 'ავტომობილი არ გაქვთ რეგისტრირებული.'; break; }
        const from = p.slots.from || Math.ceil((t + 5 * MIN) / (15 * MIN)) * 15 * MIN;
        const to = p.slots.to || from + (p.slots.durationMin || 120) * MIN;
        const res = svc.createReservation(user, { vehicleId: v.id, from, to, spaceCode: p.slots.spaceCode || null, source: 'NLP' });
        out.action = { type: 'reservation', result: res };
        if (res.waitlisted) {
          reply.en = `No bay was free for that interval, so you are on the waiting list (position ${res.position}). I did not create a reservation.`;
          reply.ka = `ამ ინტერვალზე თავისუფალი ადგილი არ იყო, ამიტომ დაემატეთ მოლოდინის სიას (პოზიცია ${res.position}). ჯავშანი არ შექმნილა.`;
        } else {
          reply.en = `Reserved ${res.space} from ${new Date(res.reservation.arrival_ts).toLocaleTimeString()} to ${new Date(res.reservation.departure_ts).toLocaleTimeString()} — ${(res.quote.totalTetri / 100).toFixed(2)} GEL. Code ${res.reservation.code}.`;
          reply.ka = `დაჯავშნილია ${res.space} ${new Date(res.reservation.arrival_ts).toLocaleTimeString()}-დან ${new Date(res.reservation.departure_ts).toLocaleTimeString()}-მდე — ${(res.quote.totalTetri / 100).toFixed(2)} GEL. კოდი ${res.reservation.code}.`;
        }
        break;
      }
      case 'extend': {
        const r = get(`SELECT * FROM reservations WHERE user_id=? AND status IN ('CONFIRMED','CHECKED_IN') ORDER BY arrival_ts LIMIT 1`, user.id);
        if (!r) { reply.en = 'You have no active reservation to extend.'; reply.ka = 'გასაგრძელებელი აქტიური ჯავშანი არ გაქვთ.'; break; }
        const nd = p.slots.to || r.departure_ts + (p.slots.durationMin || 60) * MIN;
        const res = svc.extendReservation(user, r.id, nd);
        out.action = { type: 'extension', result: res };
        reply.en = res.approved ? `Extension approved to ${new Date(nd).toLocaleTimeString()}; extra ${(res.quote.totalTetri / 100).toFixed(2)} GEL.` : `Extension refused: ${res.message.en}`;
        reply.ka = res.approved ? `გაგრძელება დამტკიცდა ${new Date(nd).toLocaleTimeString()}-მდე; დამატებით ${(res.quote.totalTetri / 100).toFixed(2)} GEL.` : `გაგრძელება უარყოფილია: ${res.message.ka}`;
        break;
      }
      case 'cancel': {
        const r = get(`SELECT * FROM reservations WHERE user_id=? AND status IN ('CONFIRMED','PENDING') ORDER BY arrival_ts LIMIT 1`, user.id);
        if (!r) { reply.en = 'You have no active reservation to cancel.'; reply.ka = 'გასაუქმებელი აქტიური ჯავშანი არ გაქვთ.'; break; }
        svc.cancelReservation(user, r.id);
        out.action = { type: 'cancelled', code: r.code };
        reply.en = `Reservation ${r.code} cancelled and the space was released.`; reply.ka = `ჯავშანი ${r.code} გაუქმდა და ადგილი გათავისუფლდა.`; break;
      }
      case 'explain': {
        const cam = get(`SELECT ce.*, g.reason AS gate_reason FROM camera_events ce LEFT JOIN gate_events g ON g.id = ce.id WHERE ce.decision IN ('DENY','REQUIRE_SECONDARY','REQUIRE_MANUAL') ORDER BY ce.id DESC LIMIT 1`);
        if (!cam) { reply.en = 'There are no rejected entry attempts on record.'; reply.ka = 'უარყოფილი შესვლის მცდელობა არ არის დაფიქსირებული.'; out.action = { type: 'none' }; break; }
        const rule = (cam.reason || '').split(':')[0];
        const r = [...kb.RULES.entry].find(x => x.code === rule);
        out.action = { type: 'explanation', cameraEvent: cam, rule: r ? { code: r.code, condition: r.condition } : null };
        reply.en = `Last rejection: plate ${cam.plate_text}, rule ${rule}. ${r ? r.msg.en : cam.reason}`;
        reply.ka = `ბოლო უარი: ნომერი ${cam.plate_text}, წესი ${rule}. ${r ? r.msg.ka : cam.reason}`; break;
      }
      case 'event': {
        const ev = get(`SELECT * FROM events WHERE ends_at > ? ORDER BY starts_at LIMIT 1`, t);
        if (!ev) { reply.en = 'No upcoming event raises demand beyond the normal lecture schedule.'; reply.ka = 'მომავალი ღონისძიება მოთხოვნას არ ზრდის.'; out.action = { type: 'none' }; break; }
        const cap = svc.eventCapacity(ev.starts_at, ev.ends_at, ev.expected_vehicles);
        out.action = { type: 'event', event: ev, capacity: cap };
        reply.en = `“${ev.title}” expects ${ev.attendees} attendees and ${ev.expected_vehicles} vehicles; ${cap.allocatable} bays are available in that window (${cap.unaccommodated} cannot be accommodated).`;
        reply.ka = `„${ev.title}“ — ${ev.attendees} მონაწილე და ${ev.expected_vehicles} ავტომობილი; ამ ფანჯარაში ${cap.allocatable} ადგილია თავისუფალი (${cap.unaccommodated} ვერ დაკმაყოფილდება).`; break;
      }
      default:
        reply.en = rls.en; reply.ka = rls.ka; out.action = { type: 'unknown' };
    }
  } catch (e) {
    const m = e?.extra || {};
    out.action = { type: 'error', code: e.code || 'ERROR', rule: m.rule || e.code, detail: m.detail || null, message: { en: m.message_en || e.message, ka: m.message_ka || e.message } };
    reply.en = `I could not do that: ${m.message_en || e.message}${m.rule ? ` (rule ${m.rule})` : ''}`;
    reply.ka = `ვერ შევასრულე: ${m.message_ka || e.message}${m.rule ? ` (წესი ${m.rule})` : ''}`;
  }
  return out;
}

/* ------------------------------------------------------------ router */
const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  routes.push({ method, re, keys, handler });
};

/* auth */
route('POST', '/api/auth/login', async ({ body }) => svc.login(body.email, body.password));
route('GET', '/api/me', ({ user }) => ({ user: svc.publicUser(user), demoAccounts: DEMO }));
route('GET', '/api/demo-accounts', () => DEMO);
route('GET', '/api/bootstrap', ({ user }) => ({ user: svc.publicUser(user), ...svc.dashboard(user) }));
route('GET', '/api/dashboard', ({ user }) => svc.dashboard(user));
route('GET', '/api/spaces', () => svc.spacesWithSession());
route('GET', '/api/analytics', ({ user }) => { svc.requireRole(user, ['ADMIN', 'ORGANIZER']); return svc.analytics(); });

/* vehicles */
route('GET', '/api/vehicles', ({ user }) => ({ vehicles: all(`SELECT * FROM vehicles WHERE user_id=?`, user.id) }));
route('POST', '/api/vehicles', ({ user, body }) => {
  const plate = svc.plateFormat(body.plate);
  if (!/^[A-Z]{2}-\d{3}-[A-Z]{2}$/.test(plate)) throw new svc.AppError(400, 'PLATE', 'Plate must look like AA-123-BB.', { message_en: 'Plate must look like AA-123-BB.', message_ka: 'ნომერი უნდა იყოს ფორმატში AA-123-BB.' });
  const type = ['petrol', 'diesel', 'hybrid', 'electric'].includes(body.vehicleType) ? body.vehicleType : 'petrol';
  if (get(`SELECT id FROM vehicles WHERE normalized_plate=?`, db.normPlate(plate))) throw new svc.AppError(409, 'DUPLICATE', 'This plate is already registered.', { message_en: 'This plate is already registered.', message_ka: 'ეს ნომერი უკვე რეგისტრირებულია.' });
  const r = run(`INSERT INTO vehicles(user_id,plate,normalized_plate,make,model,color,vehicle_type,is_ev,accessible_permit,verified,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    user.id, plate, db.normPlate(plate), body.make || null, body.model || null, body.color || null, type, type === 'electric' ? 1 : 0,
    body.accessiblePermit && user.accessible_permit ? 1 : 0, 1, now());
  db.audit(user, 'VEHICLE_ADD', 'vehicle', r.lastInsertRowid, { plate });
  return { vehicle: get(`SELECT * FROM vehicles WHERE id=?`, r.lastInsertRowid) };
});
route('DELETE', '/api/vehicles/:id', ({ user, params }) => {
  const v = get(`SELECT * FROM vehicles WHERE id=?`, params.id);
  if (!v || v.user_id !== user.id) throw new svc.AppError(404, 'NOT_FOUND', 'Vehicle not found.', { message_en: 'Vehicle not found.', message_ka: 'ავტომობილი ვერ მოიძებნა.' });
  const used = get(`SELECT COUNT(*) c FROM reservations WHERE vehicle_id=? AND status IN ('CONFIRMED','CHECKED_IN','PENDING')`, v.id).c;
  if (used) throw new svc.AppError(409, 'IN_USE', 'Vehicle has active reservations.', { message_en: 'Vehicle has active reservations.', message_ka: 'ავტომობილს აქტიური ჯავშნები აქვს.' });
  run(`DELETE FROM vehicles WHERE id=?`, v.id); db.audit(user, 'VEHICLE_REMOVE', 'vehicle', v.id, { plate: v.plate });
  return { ok: true };
});

/* reservations */
route('POST', '/api/reservations/preview', ({ user, body }) => svc.previewReservation(user, body));
route('POST', '/api/reservations', ({ user, body }) => svc.createReservation(user, body));
route('POST', '/api/reservations/:id/cancel', ({ user, params }) => svc.cancelReservation(user, Number(params.id)));
route('POST', '/api/reservations/:id/extend', ({ user, params, body }) => svc.extendReservation(user, Number(params.id), body.newDeparture));
route('POST', '/api/waitlist/:id/respond', ({ user, params, body }) => svc.respondToOffer(user, Number(params.id), !!body.accept));

/* gate */
route('POST', '/api/gate/entry', ({ user, body }) => {
  const method = ['ANPR', 'QR', 'MANUAL', 'OVERRIDE'].includes(body.method) ? body.method : 'ANPR';
  if (method === 'OVERRIDE') svc.requireRole(user, ['ADMIN']);
  return svc.gateEntry({ plate: body.plate, confidence: body.confidence ?? null, method, qrToken: body.qrToken || null, actor: user, overrideReason: body.reason || null, imageRef: body.imageRef || null, source: body.source || 'UPLOAD' });
});
route('POST', '/api/gate/exit', ({ user, body }) => svc.gateExit({ plate: body.plate, paymentOutcome: body.paymentOutcome === 'fail' ? 'fail' : 'success', actor: user }));
route('POST', '/api/gate/scan', ({ user, body }) => {
  // camera event log for secondary verification flows (QR shown, confidence low). No gate action.
  svc.housekeeping();
  const fmt = svc.plateFormat(body.plate);
  const r = run(`INSERT INTO camera_events(source,plate_text,confidence,secondary_required,decision,reason,reservation_id,image_ref,model,created_at) VALUES('UPLOAD',?,?,?,?,?,?,?,?,?)`,
    fmt, body.confidence ?? null, 1, body.decision || 'REQUIRE_SECONDARY', body.reason || 'low confidence', body.reservationId ?? null, body.imageRef || null, 'MLP-OCR (client-side)', now());
  return { ok: true, id: Number(r.lastInsertRowid) };
});
route('POST', '/api/sessions/:id/settle', ({ user, params }) => svc.settleUnpaid(user, Number(params.id)));

/* events & vip */
route('POST', '/api/events', ({ user, body }) => svc.createEvent(user, body));
route('GET', '/api/events', () => ({ events: all(`SELECT * FROM events ORDER BY starts_at`) }));
route('GET', '/api/events/capacity', ({ query }) => svc.eventCapacity(Number(query.from), Number(query.to), Number(query.vehicles || 0)));
route('POST', '/api/events/:id/allocate', ({ user, params, body }) => svc.allocateEvent(user, Number(params.id), { vehicleCount: body.vehicleCount ?? null }));
route('POST', '/api/events/:id/guests', ({ user, params, body }) => {
  svc.requireRole(user, ['ORGANIZER', 'ADMIN']);
  const r = run(`INSERT INTO event_guests(event_id,name,plate,invite_code,status) VALUES(?,?,?,?,'INVITED')`, Number(params.id), body.name || null, body.plate ? svc.plateFormat(body.plate) : null, 'GI-' + Math.random().toString(36).slice(2, 7).toUpperCase());
  return { guest: get(`SELECT * FROM event_guests WHERE id=?`, r.lastInsertRowid) };
});
route('POST', '/api/admin/vip/:code', ({ user, params, body }) => svc.designateVip(user, params.code, body));
route('DELETE', '/api/admin/vip/:code', ({ user, params }) => svc.releaseVip(user, params.code));

/* admin */
route('GET', '/api/admin/audit', ({ user }) => { svc.requireRole(user, ['ADMIN']); return { logs: all(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200`) }; });
route('GET', '/api/admin/camera', ({ user }) => { svc.requireRole(user, ['ADMIN']); return { events: all(`SELECT * FROM camera_events ORDER BY id DESC LIMIT 100`) }; });
route('GET', '/api/admin/gate', ({ user }) => { svc.requireRole(user, ['ADMIN']); return { events: all(`SELECT * FROM gate_events ORDER BY id DESC LIMIT 100`) }; });
route('POST', '/api/admin/tariffs', ({ user, body }) => svc.updateTariff(user, body.category, body.hourlyRateTetri));
route('POST', '/api/admin/periods/:id', ({ user, params, body }) => svc.updatePeriod(user, Number(params.id), body));
route('POST', '/api/admin/bands/:id', ({ user, params, body }) => svc.updateBand(user, Number(params.id), body));
route('POST', '/api/admin/settings', ({ user, body }) => svc.updateSettings(user, body));
route('POST', '/api/admin/spaces/:code', ({ user, params, body }) => svc.setSpaceStatus(user, params.code, body));
route('POST', '/api/admin/clock', ({ user, body }) => {
  svc.requireRole(user, ['ADMIN']);
  if (body.reset) { db.resetClock(); return { ok: true, now: now() }; }
  if (body.set) { db.setClockShift(Number(body.set) - Date.now()); return { ok: true, now: now() }; }
  const delta = Number(body.shiftMs || 0);
  if (!Number.isFinite(delta)) throw new svc.AppError(400, 'CLOCK', 'shiftMs must be a number.', { message_en: 'shiftMs must be a number.', message_ka: 'shiftMs უნდა იყოს რიცხვი.' });
  db.shiftClock(delta);
  return { ok: true, now: now() };
});
route('POST', '/api/admin/retrain', ({ user }) => { svc.requireRole(user, ['ADMIN']); return { metrics: ml.retrain() }; });
route('POST', '/api/admin/reset-demo', ({ user }) => {
  svc.requireRole(user, ['ADMIN']);
  for (const t of ['payments', 'extensions', 'parking_sessions', 'camera_events', 'gate_events', 'waitlist', 'event_guests', 'reservations', 'ai_predictions', 'audit_logs'])
    run(`DELETE FROM ${t}`);
  run(`UPDATE spaces SET base_status='AVAILABLE', vip_until=NULL, vip_note=NULL, vip_reservation_id=NULL, charger_status=CASE WHEN code='EV03' THEN 'FAULT' ELSE charger_status END`);
  run(`UPDATE users SET unpaid_balance_tetri=0`);
  db.resetClock(); db.audit(user, 'DEMO_RESET', 'system', 'demo', {});
  return { ok: true };
});

/* AI endpoints */
route('GET', '/api/ai/knowledge', () => ({ catalog: kb.ruleCatalog(), totalRules: kb.ruleCatalog().reduce((a, g) => a + g.rules.length, 0) }));
route('POST', '/api/ai/knowledge/evaluate', ({ user, body }) => {
  // evaluate an arbitrary eligibility case through the rule engine (for the AI lab)
  const { goal = 'reserve', vehicleId, spaceCode, from, to, plate, confidence, method = 'ANPR' } = body;
  if (goal === 'entry') {
    const t = now();
    const res = svc.gateEntry({ plate, confidence, method, actor: user, silent: true });
    return { decision: res.decision, rule: res.rule, detail: res.detail, message: res.message, trace: res.trace || null };
  }
  const vehicle = svc.getVehicle(Number(vehicleId));
  if (!vehicle) return { decision: 'DENY', rule: 'RB-03', detail: 'vehicle missing', message: { en: 'Vehicle not found.', ka: 'ავტომობილი ვერ მოიძებნა.' }, trace: [] };
  const f = Number(from) || now() + 10 * MIN, tt = Number(to) || f + HOUR;
  const opts = svc.listAvailableOptions(user, vehicle.id, f, tt);
  const code = spaceCode || 'P01';
  const sp = all(`SELECT * FROM spaces WHERE code=?`, code)[0];
  const found = opts.find(o => o.code === code);
  const pv = svc.previewReservation(user, { vehicleId: vehicle.id, from: f, to: tt });
  return { decision: found ? (found.eligible ? 'ALLOW' : 'DENY') : 'DENY', rule: found?.rule || 'RB-09', detail: found?.detail, message: found?.message,
    trace: pv.trace, candidate: code, options: opts.slice(0, 8) };
});
route('GET', '/api/ai/search', ({ query }) => svc.aiSearch(query.space || 'P01', query.from || null, query.to || null));
route('POST', '/api/ai/uncertainty', ({ body }) => svc.aiUncertainty(body));
route('POST', '/api/ai/optimize', ({ body }) => svc.aiOptimize(body));
route('GET', '/api/ai/forecast', ({ query }) => svc.aiMlForecast({ ref: query.ref || null }));
route('POST', '/api/ai/nlp', ({ user, body }) => assistant(user, body.text || ''));
route('POST', '/api/ai/plate-scan', ({ body }) => {
  // log an ANPR observation without opening the gate; decision mirrors the Bayesian posterior
  const post = unc.platePosterior({ confidence: body.confidence, formatOk: /^[A-Z]{2}-\d{3}-[A-Z]{2}$/.test(body.plate || ''), matchesReservation: !!body.matchesReservation, lang: body.lang });
  return { posterior: post };
});

const DEMO = [
  { email: 'admin@cu.edu.ge', role: 'ADMIN', name: 'Administrator' },
  { email: 'security@cu.edu.ge', role: 'ADMIN', name: 'Security officer' },
  { email: 'organizer@cu.edu.ge', role: 'ORGANIZER', name: 'Event office' },
  { email: 'prof.kavtaradze@cu.edu.ge', role: 'PROFESSOR', name: 'Professor' },
  { email: 'staff.tsiklauri@cu.edu.ge', role: 'STAFF', name: 'Staff' },
  { email: 'student.nino@cu.edu.ge', role: 'STUDENT', name: 'Nino (petrol + EV)' },
  { email: 'student.luka@cu.edu.ge', role: 'STUDENT', name: 'Luka' },
  { email: 'student.mariam@cu.edu.ge', role: 'STUDENT', name: 'Mariam (accessible permit)' },
  { email: 'guest.giorgi@cu.edu.ge', role: 'GUEST', name: 'Guest (invited)' },
];

const PUBLIC_ROUTES = new Set(['POST /api/auth/login', 'GET /api/demo-accounts']);

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const path = decodeURIComponent(url.pathname);
  try {
    if (path.startsWith('/api/')) {
      const method = req.method.toUpperCase();
      if (method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' }); return res.end(); }
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = path.match(r.re);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
        const body = method === 'GET' ? {} : await readBody(req);
        const user = auth(req);
        if (!PUBLIC_ROUTES.has(`${method} ${path}`)) {
          if (!user) return json(res, 401, { error: 'UNAUTHENTICATED', message_en: 'Please sign in.', message_ka: 'გაიარეთ ავტორიზაცია.', detail: { message_en: 'Please sign in.', message_ka: 'გაიარეთ ავტორიზაცია.' } });
          if (path.startsWith('/api/admin') && user.role !== 'ADMIN') return json(res, 403, { error: 'FORBIDDEN', message_en: 'Administrator role required.', message_ka: 'საჭიროა ადმინისტრატორის როლი.', detail: { message_en: 'Administrator role required.', message_ka: 'საჭიროა ადმინისტრატორის როლი.' } });
        }
        const out = await r.handler({ req, res, user, params, body, query: Object.fromEntries(url.searchParams) });
        return json(res, 200, out ?? { ok: true });
      }
      return json(res, 404, { error: 'NOT_FOUND', detail: { message_en: 'Unknown API route', message_ka: 'უცნობი API მარშრუტი' } });
    }
    // static
    let file = normalize(path).replace(/^(\.\.[/\\])+/, '');
    let fp = join(PUBLIC, file === '/' || file === '\\' ? 'index.html' : file);
    if (!existsSync(fp) || (await stat(fp)).isDirectory()) fp = join(PUBLIC, 'index.html');
    const data = await readFile(fp);
    res.writeHead(200, { 'Content-Type': MIME[extname(fp)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  } catch (e) {
    if (e instanceof svc.AppError) {
      const x = e.extra || {};
      return json(res, e.status, { error: e.code, rule: x.rule || null, detail: { message_en: x.message_en || e.message, message_ka: x.message_ka || e.message, ...x } });
    }
    console.error('API error', e);
    return json(res, 500, { error: 'INTERNAL', detail: { message_en: 'Internal server error: ' + e.message, message_ka: 'შიდა შეცდომა: ' + e.message } });
  }
});

server.listen(PORT, () => {
  console.log(`Smart Parking running at http://localhost:${PORT}`);
  try { ml.ensureModel(); console.log('ML models trained:', JSON.stringify(ml.metrics().occupancy), JSON.stringify(ml.metrics().noShow)); } catch (e) { console.error('ML train failed', e); }
});
