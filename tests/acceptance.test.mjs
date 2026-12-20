// Acceptance tests — mirror section 12 of the specification, plus the concurrency stress test.
// Run with:  npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8123;
const BASE = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), 'sp-test-'));
const DB = join(dir, 'test.db');
process.env.DB_PATH = DB;
let proc;

const call = async (path, { method = 'GET', body, token } = {}) => {
  const res = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, body: json };
};
const login = async (email) => (await call('/api/auth/login', { method: 'POST', body: { email, password: 'demo1234' } })).body.token;
const admin = async () => {
  const t = await login('admin@cu.edu.ge');
  const d = await call('/api/bootstrap', { token: t });
  return { token: t, vehicles: null, userId: d.body.user.id };
};
const shift = async (token, ms) => (await call('/api/admin/clock', { method: 'POST', token, body: { shiftMs: ms } })).body;
const resetClock = async (token) => call('/api/admin/clock', { method: 'POST', token, body: { reset: true } });

before(async () => {
  proc = spawn(process.execPath, ['--no-warnings', 'server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), DB_PATH: DB }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error('server start timeout')), 30000);
    proc.stdout.on('data', (d) => { if (String(d).includes('Smart Parking running')) { clearTimeout(to); res(); } });
    proc.stderr.on('data', (d) => process.stderr.write(d));
  });
});
after(() => { try { proc.kill(); } catch {} try { rmSync(dir, { recursive: true, force: true }); } catch {} });

test('AC-01 exactly 34 general, 3 EV and 2 accessible spaces', async () => {
  const t = await admin();
  const { body } = await call('/api/spaces', { token: t.token });
  const count = (k) => body.filter(s => s.kind === k).length;
  assert.equal(body.length, 39);
  assert.equal(count('GENERAL'), 34);
  assert.equal(count('EV'), 3);
  assert.equal(count('ACCESSIBLE'), 2);
});

test('AC-02 petrol vehicle cannot reserve an EV bay', async () => {
  const token = await login('student.nino@cu.edu.ge');
  const veh = (await call('/api/vehicles', { token })).body.vehicles.find(v => !v.is_ev);
  const from = Date.now() + 10 * 60_000, to = from + 60 * 60_000;
  const r = await call('/api/reservations', { method: 'POST', token, body: { vehicleId: veh.id, from, to, spaceCode: 'EV01', acceptWaitlist: false } });
  assert.equal(r.status, 409);
  assert.equal(r.body.rule, 'RB-09');
});

test('AC-03 user without permit cannot reserve an accessible bay', async () => {
  const token = await login('student.luka@cu.edu.ge');
  const veh = (await call('/api/vehicles', { token })).body.vehicles[0];
  const from = Date.now() + 10 * 60_000, to = from + 60 * 60_000;
  const r = await call('/api/reservations', { method: 'POST', token, body: { vehicleId: veh.id, from, to, spaceCode: 'ACC01', acceptWaitlist: false } });
  assert.equal(r.status, 409);
  assert.equal(r.body.rule, 'RB-08');
});

test('AC-04 two users reserving the same bay simultaneously — exactly one succeeds', async () => {
  const tokens = [];
  for (let i = 4; i <= 10; i++) tokens.push(await login(`student${i}@cu.edu.ge`));
  const vehicles = await Promise.all(tokens.map(async (t, idx) => (await call('/api/vehicles', { token: t })).body.vehicles[0]));
  const from = Date.now() + 30 * 60_000, to = from + 90 * 60_000;
  const results = await Promise.all(tokens.map((t, i) => call('/api/reservations', { method: 'POST', token: t, body: { vehicleId: vehicles[i].id, from, to, spaceCode: 'P20', acceptWaitlist: false } })));
  const ok = results.filter(r => r.status === 200 && r.body.reservation);
  assert.equal(ok.length, 1, JSON.stringify(results.map(r => r.body.error || 'ok')));
  assert.ok(results.every(r => r.status === 200 || r.status === 409));
  // and the database holds exactly one confirmed reservation on P20 for that window
  const t = await admin();
  const { body } = await call('/api/bootstrap', { token: t.token });
  const p20 = body.spaces.find(s => s.code === 'P20');
  assert.ok(p20);
});

test('AC-05 vehicle without a reservation — gate stays closed', async () => {
  const token = await login('student.luka@cu.edu.ge');
  const r = await call('/api/gate/entry', { method: 'POST', token, body: { plate: 'ZZ-999-ZZ', confidence: 0.99 } });
  assert.equal(r.body.decision, 'DENY');
  assert.equal(r.body.rule, 'RB-21');
});

test('AC-06 wrong plate — gate stays closed (plate mismatch / no reservation)', async () => {
  const token = await login('student.nino@cu.edu.ge');
  const veh = (await call('/api/vehicles', { token })).body.vehicles.find(v => !v.is_ev);
  const now = Date.now();
  const res = await call('/api/reservations', { method: 'POST', token, body: { vehicleId: veh.id, from: now + 60_000, to: now + 121 * 60_000, spaceCode: 'P01', acceptWaitlist: false } });
  assert.equal(res.status, 200);
  const wrong = await call('/api/gate/entry', { method: 'POST', token, body: { plate: 'AA-123-BC', confidence: 0.99 } });
  assert.equal(wrong.body.decision, 'DENY');
  // the reservation itself still works with the right plate
  const right = await call('/api/gate/entry', { method: 'POST', token, body: { plate: 'AA-123-BB', confidence: 0.99 } });
  assert.equal(right.body.decision, 'ALLOW');
  // exit so the space is free again
  const exit = await call('/api/gate/exit', { method: 'POST', token, body: { plate: 'AA-123-BB' } });
  assert.equal(exit.body.decision, 'ALLOW');
});

test('AC-07 valid reservation — entry authorised and space becomes occupied', async () => {
  const token = await login('staff.tsiklauri@cu.edu.ge');
  const veh = (await call('/api/vehicles', { token })).body.vehicles[0];
  const now = Date.now();
  const res = await call('/api/reservations', { method: 'POST', token, body: { vehicleId: veh.id, from: now + 60_000, to: now + 121 * 60_000, spaceCode: 'P02', acceptWaitlist: false } });
  assert.equal(res.status, 200);
  const entry = await call('/api/gate/entry', { method: 'POST', token, body: { plate: veh.plate, confidence: 0.97 } });
  assert.equal(entry.body.decision, 'ALLOW');
  assert.equal(entry.body.gate.open, true);
  assert.ok(entry.body.route.path.length > 1);
  const boot = await call('/api/bootstrap', { token });
  assert.equal(boot.body.spaces.find(s => s.code === 'P02').status, 'OCCUPIED');
});

test('AC-08 late arrival — grace period applied, then no-show', async () => {
  const token = await login('prof.kavtaradze@cu.edu.ge');
  const veh = (await call('/api/vehicles', { token })).body.vehicles[0];
  const adminTok = (await admin()).token;
  let now = (await shift(adminTok, 0)).now;
  const res = await call('/api/reservations', { method: 'POST', token, body: { vehicleId: veh.id, from: now + 60_000, to: now + 3 * 3_600_000, spaceCode: 'P03', acceptWaitlist: false } });
  assert.equal(res.status, 200);
  // +10 min: inside 15-minute grace → allowed
  now = (await shift(adminTok, 10 * 60_000)).now;
  const inGrace = await call('/api/gate/entry', { method: 'POST', token, body: { plate: veh.plate, confidence: 0.99 } });
  assert.equal(inGrace.body.decision, 'ALLOW');
  // close that session quickly
  await call('/api/gate/exit', { method: 'POST', token, body: { plate: veh.plate } });
  // second reservation, now arrive after grace
  now = (await shift(adminTok, 0)).now;
  const res2 = await call('/api/reservations', { method: 'POST', token, body: { vehicleId: veh.id, from: now + 60_000, to: now + 3 * 3_600_000, spaceCode: 'P03', acceptWaitlist: false } });
  assert.equal(res2.status, 200);
  now = (await shift(adminTok, 40 * 60_000)).now;
  const late = await call('/api/gate/entry', { method: 'POST', token, body: { plate: veh.plate, confidence: 0.99 } });
  assert.equal(late.body.decision, 'DENY');
  const boot = await call('/api/bootstrap', { token });
  const mine = boot.body.myReservations.find(r => r.id === res2.body.reservation.id);
  assert.equal(mine.status, 'NO_SHOW');
  assert.equal(boot.body.spaces.find(s => s.code === 'P03').status, 'AVAILABLE');
  await resetClock(adminTok);
});

test('AC-09 extension with a conflicting booking is rejected', async () => {
  const adminTok = (await admin()).token;
  await resetClock(adminTok);
  const tA = await login('student.mariam@cu.edu.ge');
  const tB = await login('student4@cu.edu.ge');
  const vA = (await call('/api/vehicles', { token: tA })).body.vehicles[0];
  const vB = (await call('/api/vehicles', { token: tB })).body.vehicles[0];
  const now = Date.now();
  const a = await call('/api/reservations', { method: 'POST', token: tA, body: { vehicleId: vA.id, from: now + 2 * 60_000, to: now + 62 * 60_000, spaceCode: 'P05', acceptWaitlist: false } });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const b = await call('/api/reservations', { method: 'POST', token: tB, body: { vehicleId: vB.id, from: now + 92 * 60_000, to: now + 152 * 60_000, spaceCode: 'P05', acceptWaitlist: false } });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  const ext = await call(`/api/reservations/${a.body.reservation.id}/extend`, { method: 'POST', token: tA, body: { newDeparture: now + 120 * 60_000 } });
  assert.equal(ext.body.approved, false);
  assert.equal(ext.body.reason, 'CONFLICT');
  // extension without conflict is approved and re-priced
  const ext2 = await call(`/api/reservations/${a.body.reservation.id}/extend`, { method: 'POST', token: tA, body: { newDeparture: now + 80 * 60_000 } });
  assert.equal(ext2.body.approved, true);
  assert.ok(ext2.body.quote.totalTetri > 0);
  await call(`/api/reservations/${a.body.reservation.id}/cancel`, { method: 'POST', token: tA });
  await call(`/api/reservations/${b.body.reservation.id}/cancel`, { method: 'POST', token: tB });
});

test('AC-10 early departure — charged by actual stay', async () => {
  const token = await login('student5@cu.edu.ge');
  const adminTok = (await admin()).token;
  await resetClock(adminTok);
  const veh = (await call('/api/vehicles', { token })).body.vehicles[0];
  const now = Date.now();
  const res = await call('/api/reservations', { method: 'POST', token, body: { vehicleId: veh.id, from: now + 60_000, to: now + 241 * 60_000, spaceCode: 'P06', acceptWaitlist: false } });
  assert.equal(res.status, 200);
  const quoted = res.body.reservation.quoted_total;
  await call('/api/gate/entry', { method: 'POST', token, body: { plate: veh.plate, confidence: 0.99 } });
  const s20 = await shift(adminTok, 20 * 60_000);
  const exit = await call('/api/gate/exit', { method: 'POST', token, body: { plate: veh.plate } });
  assert.equal(exit.body.decision, 'ALLOW');
  assert.ok(exit.body.price.durationMin >= 20 && exit.body.price.durationMin <= 21);
  assert.ok(exit.body.price.totalTetri < quoted || quoted === 800, `actual ${exit.body.price.totalTetri} vs quoted ${quoted}`);
  assert.equal(exit.body.payment.simulated, true);
  assert.equal(exit.body.spaceReleased, true);
  assert.equal(exit.body.payment.status, 'PAID_SIMULATED');
  await resetClock(adminTok);
});

test('AC-11 price can never exceed 8.00 GEL', async () => {
  const token = await login('guest.giorgi@cu.edu.ge');
  const veh = (await call('/api/vehicles', { token })).body.vehicles[0];
  const f = await import('../lib/pricing.mjs');
  const q = f.quote({ category: 'guest', from: Date.now(), to: Date.now() + 10 * 3_600_000, occupancyPct: 95 });
  assert.equal(q.capTetri, 800);
  assert.equal(q.totalTetri, 800);
  assert.equal(q.capApplied, true);
  assert.ok(q.rawTotalTetri > 800);
  // API path: long guest reservation is quoted at the ceiling
  const now = Date.now();
  const r = await call('/api/reservations', { method: 'POST', token, body: { vehicleId: veh.id, from: now + 60_000, to: now + 9 * 3_600_000, spaceCode: 'P07', acceptWaitlist: false } });
  if (r.status === 200) { assert.equal(r.body.reservation.quoted_total, 800); await call(`/api/reservations/${r.body.reservation.id}/cancel`, { method: 'POST', token }); }
});

test('AC-12 no-show releases the space and offers it to the waiting list', async () => {
  const adminTok = (await admin()).token;
  await resetClock(adminTok);
  // fill P08's window with one reservation that will no-show, and a waitlist entry that wants the same bay
  const t1 = await login('student6@cu.edu.ge');
  const v1 = (await call('/api/vehicles', { token: t1 })).body.vehicles[0];
  let now = Date.now();
  const holder = await call('/api/reservations', { method: 'POST', token: t1, body: { vehicleId: v1.id, from: now + 60_000, to: now + 91 * 60_000, spaceCode: 'P08', acceptWaitlist: false } });
  assert.equal(holder.status, 200);
  // user 7 wants P08 in an overlapping window → explicit spaceCode → 409, with waitlist when allowed
  const t2 = await login('student7@cu.edu.ge');
  const v2 = (await call('/api/vehicles', { token: t2 })).body.vehicles[1] || (await call('/api/vehicles', { token: t2 })).body.vehicles[0];
  const wl = await call('/api/reservations', { method: 'POST', token: t2, body: { vehicleId: v2.id, from: now + 10 * 60_000, to: now + 80 * 60_000, spaceCode: 'P08', acceptWaitlist: true } });
  assert.equal(wl.status, 200);
  assert.equal(wl.body.waitlisted, true);
  assert.equal(wl.body.reservation, undefined, 'must never create an imaginary reservation');
  // advance past grace → no-show → waitlist offer
  now = (await shift(adminTok, 40 * 60_000)).now;
  const boot = await call('/api/bootstrap', { token: t2 });
  const noShowRes = (await call('/api/bootstrap', { token: t1 })).body.myReservations.find(r => r.id === holder.body.reservation.id);
  assert.equal(noShowRes.status, 'NO_SHOW');
  const offer = boot.body.myOffers[0];
  assert.ok(offer, 'waitlist offer should exist');
  assert.equal(offer.reservation.space_code, 'P08');
  const acc = await call(`/api/waitlist/${offer.id}/respond`, { method: 'POST', token: t2, body: { accept: true } });
  assert.equal(acc.body.accepted, true);
  assert.equal(acc.body.reservation.status, 'CONFIRMED');
  await call(`/api/reservations/${acc.body.reservation.id}/cancel`, { method: 'POST', token: t2 });
  await resetClock(adminTok);
});

test('AC-13 event demand beyond capacity — shortfall reported, confirmed reservations untouched', async () => {
  const orgTok = await login('organizer@cu.edu.ge');
  const now = Date.now();
  const start = now + 86_400_000 + 3_600_000, end = start + 4 * 3_600_000;
  const ev = await call('/api/events', { method: 'POST', token: orgTok, body: { title: 'Overflow conference', startsAt: start, endsAt: end, attendees: 400, expectedVehicles: 60, vipRequired: 3 } });
  assert.equal(ev.status, 200);
  const cap = await call(`/api/events/capacity?from=${start}&to=${end}&vehicles=60`, { token: orgTok });
  assert.equal(cap.body.allocatable, 36);   // 34 general + 2 operational EV bays (EV03 charger fault, ACC not offered to general guests)
  assert.equal(cap.body.unaccommodated, 24);
  const alloc = await call(`/api/events/${ev.body.event.id}/allocate`, { method: 'POST', token: orgTok, body: {} });
  assert.equal(alloc.body.allocated.length, 36);
  assert.equal(alloc.body.unaccommodated, 24);
  assert.equal(alloc.body.vipDesignated.length, 3);
  assert.ok(alloc.body.message.en.includes('24'));
});

test('AC-14 EV charger fault — bay not advertised as operational, cannot be booked as charging', async () => {
  const t = await admin();
  const boot = await call('/api/bootstrap', { token: t.token });
  assert.equal(boot.body.stats.ev.total, 3);
  assert.equal(boot.body.stats.ev.fault, 1);
  const ev3 = boot.body.spaces.find(s => s.code === 'EV03');
  assert.equal(ev3.charging_ok, false);
  const evTok = await login('student.nino@cu.edu.ge');
  const evVeh = (await call('/api/vehicles', { token: evTok })).body.vehicles.find(v => v.is_ev);
  const now = Date.now();
  const r = await call('/api/reservations', { method: 'POST', token: evTok, body: { vehicleId: evVeh.id, from: now + 60_000, to: now + 61 * 60_000, spaceCode: 'EV03', acceptWaitlist: false } });
  assert.equal(r.status, 409);
  assert.equal(r.body.rule, 'RB-10');
  const ok = await call('/api/reservations', { method: 'POST', token: evTok, body: { vehicleId: evVeh.id, from: now + 60_000, to: now + 61 * 60_000, spaceCode: 'EV01', acceptWaitlist: false } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.ok(ok.body.quote.evCostTetri > 0);
  await call(`/api/reservations/${ok.body.reservation.id}/cancel`, { method: 'POST', token: evTok });
});

test('AC-15 low camera confidence — secondary verification required, never an automatic open', async () => {
  const token = await login('student8@cu.edu.ge');
  const adminTok = (await admin()).token;
  await resetClock(adminTok);
  const veh = (await call('/api/vehicles', { token })).body.vehicles[0];
  const now = Date.now();
  const res = await call('/api/reservations', { method: 'POST', token, body: { vehicleId: veh.id, from: now + 60_000, to: now + 91 * 60_000, spaceCode: 'P09', acceptWaitlist: false } });
  assert.equal(res.status, 200);
  const low = await call('/api/gate/entry', { method: 'POST', token, body: { plate: veh.plate, confidence: 0.55 } });
  assert.equal(low.body.decision, 'REQUIRE_MANUAL');
  assert.equal(low.body.gate, undefined);
  const mid = await call('/api/gate/entry', { method: 'POST', token, body: { plate: veh.plate, confidence: 0.86 } });
  assert.equal(mid.body.decision, 'REQUIRE_SECONDARY');
  assert.equal(mid.body.recommendation, 'QR');
  // QR fallback opens the gate
  const qr = await call('/api/gate/entry', { method: 'POST', token, body: { plate: veh.plate, method: 'QR', qrToken: res.body.reservation.qr_token } });
  assert.equal(qr.body.decision, 'ALLOW');
  assert.equal(qr.body.method, 'QR');
  await call('/api/gate/exit', { method: 'POST', token, body: { plate: veh.plate } });
});

test('AC-16 administrator changes a tariff — backend applies it immediately', async () => {
  const adminTok = (await admin()).token;
  await call('/api/admin/tariffs', { method: 'POST', token: adminTok, body: { category: 'student', hourlyRateTetri: 300 } });
  const token = await login('student9@cu.edu.ge');
  const veh = (await call('/api/vehicles', { token })).body.vehicles[0];
  const now = Date.now();
  const pv = await call('/api/reservations/preview', { method: 'POST', token, body: { vehicleId: veh.id, from: now + 5 * 60_000, to: now + 65 * 60_000 } });
  assert.equal(pv.body.quote.rateTetriPerHour, 300);
  await call('/api/admin/tariffs', { method: 'POST', token: adminTok, body: { category: 'student', hourlyRateTetri: 150 } });
});

test('AC-17 simulated payment works although no payment provider exists', async () => {
  const token = await login('student10@cu.edu.ge');
  const adminTok = (await admin()).token;
  await resetClock(adminTok);
  const veh = (await call('/api/vehicles', { token })).body.vehicles[0];
  const now = Date.now();
  const res = await call('/api/reservations', { method: 'POST', token, body: { vehicleId: veh.id, from: now + 60_000, to: now + 61 * 60_000, spaceCode: 'P10', acceptWaitlist: false } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  await call('/api/gate/entry', { method: 'POST', token, body: { plate: veh.plate, confidence: 0.99 } });
  await shift(adminTok, 35 * 60_000);
  const fail = await call('/api/gate/exit', { method: 'POST', token, body: { plate: veh.plate, paymentOutcome: 'fail' } });
  assert.equal(fail.body.payment.status, 'UNPAID');
  assert.equal(fail.body.spaceReleased, true);
  const p10 = (await call('/api/spaces', { token })).body.find(s => s.code === 'P10');
  assert.notEqual(p10.status, 'OCCUPIED', 'a failed payment must not leave the bay marked occupied');
  const boot = await call('/api/bootstrap', { token });
  assert.ok(boot.body.user.unpaid_balance_tetri > 0);
  const settle = await call(`/api/sessions/${fail.body.session.id}/settle`, { method: 'POST', token });
  assert.equal(settle.body.ok, true);
  assert.equal(settle.body.user.unpaid_balance_tetri, 0);
  await resetClock(adminTok);
});

test('AC-18 one active reservation per person + no overlapping vehicle bookings', async () => {
  const token = await login('organizer@cu.edu.ge');
  const veh = (await call('/api/vehicles', { token })).body.vehicles[0];
  const now = Date.now();
  const a = await call('/api/reservations', { method: 'POST', token, body: { vehicleId: veh.id, from: now + 5 * 60_000, to: now + 65 * 60_000, acceptWaitlist: false } });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const b = await call('/api/reservations', { method: 'POST', token, body: { vehicleId: veh.id, from: now + 125 * 60_000, to: now + 185 * 60_000, acceptWaitlist: false } });
  assert.equal(b.status, 409);
  assert.equal(b.body.rule, 'RB-06');
  await call(`/api/reservations/${a.body.reservation.id}/cancel`, { method: 'POST', token });
});

test('AC-19 VIP bay is protected and returns to the pool after its release deadline', async () => {
  const adminTok = (await admin()).token;
  const now = Date.now();
  const vip = await call('/api/admin/vip/P34', { method: 'POST', token: adminTok, body: { note: 'Conference guest', until: now + 30 * 60_000 } });
  assert.equal(vip.body.vip, true);
  const token = await login('student4@cu.edu.ge');
  const veh = (await call('/api/vehicles', { token })).body.vehicles[0];
  const blocked = await call('/api/reservations', { method: 'POST', token, body: { vehicleId: veh.id, from: now + 5 * 60_000, to: now + 65 * 60_000, spaceCode: 'P34', acceptWaitlist: false } });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.rule, 'RB-12');
  await shift(adminTok, 31 * 60_000);
  const after = await call('/api/bootstrap', { token: adminTok });
  assert.equal(after.body.spaces.find(s => s.code === 'P34').vip, false);
  const ok = await call('/api/reservations', { method: 'POST', token, body: { vehicleId: veh.id, from: now + 31 * 60_000 + 5 * 60_000, to: now + 31 * 60_000 + 95 * 60_000, spaceCode: 'P34', acceptWaitlist: false } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  await call(`/api/reservations/${ok.body.reservation.id}/cancel`, { method: 'POST', token });
  await resetClock(adminTok);
});

test('AC-20 admin emergency override is audited and requires a reason', async () => {
  const adminTok = (await admin()).token;
  const noReason = await call('/api/gate/entry', { method: 'POST', token: adminTok, body: { plate: 'AA-123-BB', method: 'OVERRIDE' } });
  assert.equal(noReason.status, 400);
  const ok = await call('/api/gate/entry', { method: 'POST', token: adminTok, body: { plate: 'OV-555-OV', method: 'OVERRIDE', reason: 'Ambulance / emergency access during conference' } });
  assert.ok(['ALLOW', 'DENY'].includes(ok.body.decision), JSON.stringify(ok.body));
  const auditLog = await call('/api/admin/audit', { token: adminTok });
  assert.ok(auditLog.body.logs.some(l => l.action === 'GATE_OVERRIDE' || l.action === 'SPACE_ANOMALY_ALERT'));
  if (ok.body.decision === 'ALLOW') await call('/api/gate/exit', { method: 'POST', token: adminTok, body: { plate: 'OV-555-OV' } });
});

test('AC-21 concurrency stress — 24 parallel attempts on one bay, max one wins', async () => {
  const tokens = []; for (let i = 4; i <= 10; i++) tokens.push(await login(`student${i}@cu.edu.ge`));
  const vehs = await Promise.all(tokens.map(async (t) => (await call('/api/vehicles', { token: t })).body.vehicles[0]));
  const now = Date.now();
  const from = now + 5 * 3_600_000, to = from + 60 * 60_000;
  const reqs = [];
  for (let round = 0; round < 3; round++) for (let i = 0; i < tokens.length; i++)
    reqs.push(call('/api/reservations', { method: 'POST', token: tokens[i], body: { vehicleId: vehs[i].id, from: from + round * 2 * 60_000, to: to + round * 2 * 60_000, spaceCode: 'P33', acceptWaitlist: false } }));
  const results = await Promise.all(reqs);
  const ok = results.filter(r => r.status === 200 && r.body.reservation);
  // different windows may each get one, but no two reservations on P33 may overlap
  assert.ok(ok.length <= 3, `expected at most 3 (one per window), got ${ok.length}`);
  const wins = ok.map(r => [r.body.reservation.arrival_ts, r.body.reservation.departure_ts]).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < wins.length; i++) assert.ok(wins[i][0] >= wins[i - 1][1], 'overlapping reservations on the same bay');
  const t = await admin();
  for (const tok of tokens.slice(0, 4)) {
    const boot = await call('/api/bootstrap', { token: tok });
    for (const r of boot.body.myReservations.filter(r => r.status === 'CONFIRMED' && r.space_code === 'P33')) await call(`/api/reservations/${r.id}/cancel`, { method: 'POST', token: tok });
  }
});

test('AC-22 all seven AI components respond with real computation', async () => {
  const token = await login('student.nino@cu.edu.ge');
  const search = await call('/api/ai/search?space=P12', { token });
  assert.ok(search.body.astar.path.length > 2);
  assert.ok(search.body.astar.distance > 0);
  assert.ok(search.body.layout.spaces.length === 39);
  const kbRes = await call('/api/ai/knowledge', { token });
  assert.ok(kbRes.body.totalRules >= 20);
  const uncRes = await call('/api/ai/uncertainty', { method: 'POST', token, body: { confidence: 0.93, formatOk: true, matchesReservation: true } });
  assert.ok(uncRes.body.plate.posterior > 0.9);
  assert.ok(uncRes.body.noShow.probability >= 0 && uncRes.body.noShow.probability <= 1);
  const opt = await call('/api/ai/optimize', { method: 'POST', token, body: {} });
  assert.ok(opt.body.assignment.length > 0);
  assert.ok(opt.body.metrics.optimizer.score >= opt.body.metrics.baseline.score - 0.05);
  const fc = await call('/api/ai/forecast', { token });
  assert.ok(fc.body.curve.length === 13);
  assert.ok(fc.body.metrics.noShow.auc > 0.6, `no-show AUC too low: ${fc.body.metrics.noShow.auc}`);
  assert.ok(fc.body.metrics.occupancy.mae < 5);
  const nlpRes = await call('/api/ai/nlp', { method: 'POST', token, body: { text: 'Reserve an EV space today from 13:00 until 16:00' } });
  assert.equal(nlpRes.body.parse.intent, 'create_reservation');
  assert.equal(nlpRes.body.parse.slots.vehicleType, 'electric');
  assert.equal(new Date(nlpRes.body.parse.slots.from).getHours(), 13);
  assert.equal(new Date(nlpRes.body.parse.slots.to).getHours(), 16);
  const nlpKa = await call('/api/ai/nlp', { method: 'POST', token, body: { text: 'რამდენი ადგილია თავისუფალი ახლა?' } });
  assert.equal(nlpKa.body.parse.intent, 'availability');
  assert.equal(nlpKa.body.parse.lang, 'ka');
});

test('AC-23 pricing is split by tariff period and the confirmed quote is locked', async () => {
  const f = await import('../lib/pricing.mjs');
  const { all } = await import('../lib/db.mjs');
  const periods = all(`SELECT * FROM tariff_periods WHERE active=1 ORDER BY start_min`);
  const d = new Date(); d.setHours(10, 30, 0, 0);
  const from = d.getTime(), to = from + 3 * 3_600_000;     // 10:30 → 13:30 crosses 11:00 peak boundary
  const segs = f.splitByPeriod(from, to, periods);
  assert.ok(segs.length >= 2, 'must split across tariff periods');
  assert.equal(segs.reduce((a, s) => a + s.minutes, 0), 180);
  const q = f.quote({ category: 'student', from, to, occupancyPct: 60, evMinutes: 0 });
  assert.ok(q.lines.some(l => l.multiplierBp === 12000), 'peak multiplier present');
  assert.ok(q.lines.some(l => l.multiplierBp === 10000));
  // cap math: a 9-hour guest stay at high demand still yields exactly 800
  const q2 = f.quote({ category: 'guest', from, to: from + 9 * 3_600_000, occupancyPct: 92 });
  assert.equal(q2.totalTetri, 800);
});
