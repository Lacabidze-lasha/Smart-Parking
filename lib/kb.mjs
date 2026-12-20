// Knowledge representation + rule engine.
// Business rules are declarative data (code, stage, condition, effect, bilingual message).
// The reservation service, gate service and NLP assistant all consult this engine, so a
// policy is written once and every path enforces the same rule.

const P = { ok: true };
const fail = (detail) => ({ ok: false, detail });

export const RULES = {
  reserve: [
    { code: 'RB-01', stage: 'ELIGIBILITY', effect: 'DENY', condition: 'account.active = true',
      check: c => c.user ? P : fail('account missing'),
      msg: { en: 'Account must be active and authenticated.', ka: 'ანგარიში უნდა იყოს აქტიური და ავტორიზებული.' } },
    { code: 'RB-02', stage: 'ELIGIBILITY', effect: 'DENY', condition: "role ∈ {STUDENT, STAFF, PROFESSOR, GUEST, ORGANIZER}",
      check: c => ['STUDENT', 'STAFF', 'PROFESSOR', 'GUEST', 'ORGANIZER'].includes(c.user?.role) ? P : fail(`role=${c.user?.role}`),
      msg: { en: 'This role may not hold a parking reservation.', ka: 'ამ როლს პარკირების ჯავშნის უფლება არ აქვს.' } },
    { code: 'RB-03', stage: 'VEHICLE', effect: 'DENY', condition: 'vehicle.owner = requester',
      check: c => c.vehicle && c.vehicle.user_id === c.user.id ? P : fail('vehicle not owned by user'),
      msg: { en: 'The vehicle must be registered to the requesting user.', ka: 'ავტომობილი უნდა იყოს რეგისტრირებული მომთხოვნ მომხმარებელზე.' } },
    { code: 'RB-04', stage: 'VEHICLE', effect: 'DENY', condition: 'vehicle.verified = 1',
      check: c => c.vehicle?.verified ? P : fail('vehicle unverified'),
      msg: { en: 'The vehicle registration details are not verified.', ka: 'ავტომობილის მონაცემები ვერიფიცირებული არ არის.' } },
    { code: 'RB-05', stage: 'INTERVAL', effect: 'DENY', condition: 'arrival ≥ now-5m ∧ 15m ≤ duration ≤ max_reservation_hours ∧ departure ≤ now+horizon',
      check: c => {
        const { from, to, now, cfg } = c;
        const minMs = cfg.min_reservation_minutes * 60_000, maxMs = cfg.max_reservation_hours * 3_600_000;
        if (!(to > from)) return fail('departure must be after arrival');
        if (from < now - 5 * 60_000) return fail('arrival is in the past');
        if (to - from < minMs) return fail(`minimum duration is ${cfg.min_reservation_minutes} minutes`);
        if (to - from > maxMs) return fail(`maximum duration is ${cfg.max_reservation_hours} hours`);
        if (to > now + cfg.reservation_horizon_days * 86_400_000) return fail('beyond reservation horizon');
        return P;
      },
      msg: { en: 'The requested interval is invalid (past arrival, below minimum duration, or beyond the booking horizon).', ka: 'მოთხოვნილი ინტერვალი არასწორია (წარსულში მისვლა, მინიმალურზე მოკლე ან ჰორიზონტს სცდება).' } },
    { code: 'RB-06', stage: 'FAIRNESS', effect: 'DENY', condition: 'one active reservation per user',
      check: c => (c.activeUserReservations || []).length ? fail(`existing reservation ${c.activeUserReservations[0].code}`) : P,
      msg: { en: 'You already hold an active reservation. One active reservation per person is allowed.', ka: 'თქვენ უკვე გაქვთ აქტიური ჯავშანი. ერთი აქტიური ჯავშანი ერთ პირზე.' } },
    { code: 'RB-07', stage: 'FAIRNESS', effect: 'DENY', condition: 'vehicle not booked in an overlapping interval',
      check: c => (c.vehicleConflicts || []).length ? fail(`vehicle conflict ${c.vehicleConflicts[0].code}`) : P,
      msg: { en: 'This vehicle already has a reservation that overlaps the requested time.', ka: 'ამ ავტომობილს უკვე აქვს ჯავშანი, რომელიც მოთხოვნილ დროს ემთხვევა.' } },
    { code: 'RB-08', stage: 'SPACE_TYPE', effect: 'DENY', condition: "space.kind = ACCESSIBLE ⇒ (user.accessible_permit ∨ vehicle.accessible_permit)",
      check: c => c.space.kind !== 'ACCESSIBLE' || c.user.accessible_permit || c.vehicle.accessible_permit ? P : fail('no accessible permit'),
      msg: { en: 'Accessible spaces require a verified accessible parking permit.', ka: 'ადაპტირებული ადგილისთვის საჭიროა დადასტურებული ნებართვა.' } },
    { code: 'RB-09', stage: 'SPACE_TYPE', effect: 'DENY', condition: "space.kind = EV ⇒ vehicle.is_ev = 1",
      check: c => c.space.kind !== 'EV' || c.vehicle.is_ev ? P : fail('combustion vehicle for EV bay'),
      msg: { en: 'EV charging spaces may only be reserved by electric vehicles.', ka: 'ელექტრომობილის დამტენი ადგილი მხოლოდ ელექტრომობილს შეუძლია დაიჯავშნოს.' } },
    { code: 'RB-10', stage: 'SPACE_TYPE', effect: 'DENY', condition: "space.kind = EV ⇒ charger_status = OPERATIONAL",
      check: c => c.space.kind !== 'EV' || c.space.charger_status === 'OPERATIONAL' ? P : fail(`charger ${c.space.charger_status}`),
      msg: { en: 'The EV charger at this bay is out of service, so it is not offered as an operational charging space.', ka: 'ამ ადგილზე დამტენი გაუმართავია და არ ჩნდება მოქმედ დამტენ ადგილად.' } },
    { code: 'RB-11', stage: 'AVAILABILITY', effect: 'DENY', condition: "space.base_status = AVAILABLE",
      check: c => c.space.base_status === 'AVAILABLE' ? P : fail(`space ${c.space.base_status}`),
      msg: { en: 'This parking space is out of service for maintenance.', ka: 'ეს ადგილი ტექნიკური მომსახურებისთვის გათიშულია.' } },
    { code: 'RB-12', stage: 'VIP', effect: 'DENY', condition: 'space.vip_until > arrival ⇒ reservation is the VIP holder',
      check: c => !(c.space.vip_until && c.space.vip_until > c.from && (c.space.vip_reservation_id == null || c.space.vip_reservation_id !== c.selfReservationId)) ? P
        : fail('VIP designation active'),
      msg: { en: 'This bay is temporarily designated VIP for an invited guest.', ka: 'ეს ადგილი დროებით VIP ადგილადაა გამოყოფილი მიწვეული სტუმრისთვის.' } },
    { code: 'RB-13', stage: 'GUEST', effect: 'DENY', condition: "role = GUEST ⇒ active invitation covers interval ∧ quota not exceeded",
      check: c => {
        if (c.user.role !== 'GUEST') return P;
        const inv = c.invitation;
        if (!inv || inv.status !== 'ACTIVE') return fail('no active invitation');
        if (inv.valid_from && c.from < inv.valid_from - 15 * 60_000) return fail('before invitation window');
        if (inv.valid_to && c.to > inv.valid_to + 15 * 60_000) return fail('after invitation window');
        if ((c.invitationUsage || 0) >= inv.max_spaces) return fail('invitation quota used');
        return P;
      },
      msg: { en: 'Guest parking requires a valid invitation covering the requested time.', ka: 'სტუმრის პარკირებისთვის საჭიროა მოქმედი მოწვევა მოთხოვნილ დროზე.' } },
    { code: 'RB-14', stage: 'POLICY', effect: 'DENY', condition: 'block_unpaid ⇒ unpaid_balance = 0',
      check: c => c.cfg.block_unpaid_users && c.user.unpaid_balance_tetri > 0 ? fail(`unpaid ${c.user.unpaid_balance_tetri}`) : P,
      msg: { en: 'You have an unpaid parking balance. Clear it before booking again.', ka: 'გაქვთ გადაუხდელი ბალანსი. ჯერ დააფარეთ იგი.' } },
    { code: 'RB-15', stage: 'AVAILABILITY', effect: 'DENY', condition: 'no CONFIRMED/CHECKED_IN reservation overlaps [arrival, departure)',
      check: c => (c.spaceConflicts || []).filter(r => r.id !== c.selfReservationId).length ? fail(`overlap ${c.spaceConflicts[0].code}`) : P,
      msg: { en: 'This space is already reserved for part of the requested interval.', ka: 'ეს ადგილი მოთხოვნილი ინტერვალის ნაწილში უკვე დაჯავშნილია.' } },
  ],
  entry: [
    { code: 'RB-20', stage: 'RECOGNITION', effect: 'DENY', condition: 'plate matches ^[A-Z]{2}-\\d{3}-[A-Z]{2}$',
      check: c => /^[A-Z]{2}-\d{3}-[A-Z]{2}$/.test(c.plate || '') ? P : fail(`unreadable plate "${c.plate}"`),
      msg: { en: 'The licence plate could not be read reliably.', ka: 'სანომრე ნიშანი საიმედოდ ვერ წაიკითხა.' } },
    { code: 'RB-21', stage: 'RESERVATION', effect: 'DENY', condition: 'confirmed reservation exists for plate',
      check: c => c.reservation ? P : fail('no reservation for plate'),
      msg: { en: 'No confirmed reservation exists for this vehicle. Entry denied.', ka: 'ამ ავტომობილს დადასტურებული ჯავშანი არ აქვს. შესვლა აკრძალულია.' } },
    { code: 'RB-22', stage: 'RESERVATION', effect: 'DENY', condition: 'reservation.status = CONFIRMED',
      check: c => c.reservation.status === 'CONFIRMED' ? P : fail(`status ${c.reservation.status}`),
      msg: { en: 'The reservation is not in a state that allows entry.', ka: 'ჯავშნის სტატუსი შესვლას არ იძლევა.' } },
    { code: 'RB-23', stage: 'TIME_WINDOW', effect: 'DENY', condition: 'arrival − early_window ≤ now ≤ arrival + grace',
      check: c => {
        const { reservation: r, now, cfg } = c;
        if (now < r.arrival_ts - cfg.early_window_minutes * 60_000) return fail(`early:${Math.ceil((r.arrival_ts - now) / 60_000)}`);
        if (now > r.arrival_ts + cfg.grace_minutes * 60_000) return fail('expired');
        return P;
      },
      msg: { en: 'The vehicle is outside the permitted arrival window (too early to check in, or the grace period has passed).', ka: 'ავტომობილი დაშვებული მისვლის ფანჯრის გარეთაა (ძალიან ადრე ან მადლობის პერიოდი გასულია).' } },
    { code: 'RB-24', stage: 'MATCH', effect: 'DENY', condition: 'recognized plate = reservation.vehicle.plate',
      check: c => {
        const expected = c.plateOnReservation || c.reservation?.normalized_plate;
        const fmtExpected = expected ? expected.replace(/(.{2})(\d{3})(.{2})/, '$1-$2-$3') : null;
        return c.plate && expected === c.plate.replace(/-/g, '') ? P : fail(`mismatch ${c.plate} ≠ ${fmtExpected}`);
      },
      msg: { en: 'The recognized plate does not match the vehicle registered on this reservation.', ka: 'ამოცნობილი ნომერი არ ემთხვევა ჯავშანზე რეგისტრირებულ ავტომობილს.' } },
    { code: 'RB-25', stage: 'SPACE', effect: 'DENY', condition: "space.base_status = AVAILABLE ∧ no active session on space",
      check: c => c.space.base_status === 'AVAILABLE' && !c.spaceOccupied ? P : fail('space unavailable'),
      msg: { en: 'The assigned space is unexpectedly unusable. Entry blocked and the administrator has been alerted.', ka: 'მინიჭებული ადგილი მოულოდნელად გამოუსადეგარია. შესვლა დაბლოკილია, ადმინისტრატორი გაფრთხილებულია.' } },
    { code: 'RB-26', stage: 'UNCERTAINTY', effect: 'REQUIRE', condition: 'ANPR confidence ≥ 0.95 auto; 0.80–0.95 secondary (QR); < 0.80 manual',
      check: c => {
        if (c.method === 'QR' || c.method === 'MANUAL') return P;   // secondary verification satisfied
        if (c.method === 'OVERRIDE') return P;
        if (c.confidence == null) return fail('no recognition result');
        if (c.confidence >= c.cfg.anpr_auto_threshold) return P;
        if (c.confidence >= c.cfg.anpr_secondary_threshold) return fail('secondary:qr');
        return fail('manual:security');
      },
      msg: { en: 'Recognition confidence is too low for automatic entry. Present the reservation QR code or ask security for manual verification.', ka: 'ამოცნობის სანდოობა ავტომატური შესვლისთვის დაბალია. წარადგინეთ ჯავშნის QR კოდი ან მიმართეთ დაცვას.' } },
  ],
};

/** Evaluate a goal ('reserve' | 'entry') against a context. Returns decision + full trace. */
export function evaluate(goal, ctx) {
  const rules = RULES[goal] || [];
  const trace = [];
  let denied = null;
  for (const r of rules) {
    if (r.effect !== 'DENY') continue;
    let res;
    try { res = r.check(ctx); } catch (e) { res = { ok: false, detail: e.message }; }
    trace.push({ code: r.code, stage: r.stage, effect: r.effect, passed: res.ok, detail: res.detail || null, condition: r.condition,
      message: res.ok ? null : r.msg });
    if (!res.ok && !denied) denied = { rule: r, detail: res.detail };
  }
  if (denied) {
    return { goal, decision: 'DENY', rule: denied.rule.code, stage: denied.rule.stage, detail: denied.detail,
      message: denied.rule.msg, trace, passedCount: trace.filter(t => t.passed).length, ruleCount: rules.filter(r => r.effect === 'DENY').length };
  }
  // REQUIRE rules (uncertainty gates)
  let required = null;
  for (const r of rules) {
    if (r.effect !== 'REQUIRE') continue;
    let res;
    try { res = r.check(ctx); } catch (e) { res = { ok: false, detail: e.message }; }
    trace.push({ code: r.code, stage: r.stage, effect: r.effect, passed: res.ok, detail: res.detail || null, condition: r.condition,
      message: res.ok ? null : r.msg });
    if (!res.ok && !required) required = { rule: r, detail: res.detail };
  }
  if (required) {
    const [kind, sub] = String(required.detail).split(':');
    return { goal, decision: kind === 'secondary' ? 'REQUIRE_SECONDARY' : 'REQUIRE_MANUAL', require: kind, sub: sub || null,
      rule: required.rule.code, stage: required.rule.stage, detail: required.detail, message: required.rule.msg, trace,
      passedCount: trace.filter(t => t.passed).length, ruleCount: rules.length };
  }
  return { goal, decision: 'ALLOW', rule: null, message: null, trace, passedCount: trace.filter(t => t.passed).length, ruleCount: rules.length };
}

export function ruleCatalog() {
  return Object.entries(RULES).map(([goal, rules]) => ({
    goal, rules: rules.map(r => ({ code: r.code, stage: r.stage, effect: r.effect, condition: r.condition, msg: r.msg })),
  }));
}

/** Answer "why was this rejected?" in the user's language using the stored trace. */
export function explain(goal, decision, lang = 'en') {
  const d = evaluate(goal, {});
  const r = (RULES[goal] || []).find(x => x.code === decision?.rule);
  return { goal, rule: decision?.rule || null, stage: decision?.stage || null, message: r ? r.msg[lang] || r.msg.en : null,
    detail: decision?.detail || null };
}
