# API and business-rule specification

Base URL `http://localhost:8000`. JSON in/out. Authenticated routes require `Authorization: Bearer <token>`.

Error envelope (all failures):

```json
{ "error": "RB-09", "rule": "RB-09",
  "detail": { "message_en": "EV charging spaces may only be reserved by electric vehicles.",
              "message_ka": "ელექტრომობილის დამტენი ადგილი მხოლოდ ელექტრომობილს შეუძლია დაიჯავშნოს.",
              "detail": "combustion vehicle for EV bay", "trace": [ ... ] } }
```

## Auth and bootstrap

| Method | Route | Auth | Purpose |
|---|---|---|---|
| POST | `/api/auth/login` | — | `{email, password}` → `{token, user}` |
| GET | `/api/demo-accounts` | — | demo actor list |
| GET | `/api/bootstrap` | user | user + full dashboard snapshot (spaces, forecast, reservations, logs, tariffs, settings, vehicles) |
| GET | `/api/dashboard` | user | same dashboard payload without the user object |
| GET | `/api/spaces` | user | 39 bays with derived status, VIP flag, charger state |
| GET | `/api/analytics` | ADMIN, ORGANIZER | 14-day utilisation, revenue, no-show rate, charts, ML metrics |

## Vehicles

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/vehicles` | current user's vehicles |
| POST | `/api/vehicles` | `{plate, vehicleType, make?, model?}` — plate must match `AA-123-BB`, unique, verified |
| DELETE | `/api/vehicles/:id` | refused while the vehicle has active reservations |

## Reservations

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/reservations/preview` | `{vehicleId, from, to}` → recommended bay (BFS/A* order), KB verdict + trace, full price quote, alternatives, forecast %, expected duration, no-show risk. **No writes.** |
| POST | `/api/reservations` | `{vehicleId, from, to, spaceCode?, acceptWaitlist?}` → `{reservation, quote, space}` or `{waitlisted, position, quote, alternatives}`. Enforces RB-01…RB-15 atomically. |
| POST | `/api/reservations/:id/cancel` | CONFIRMED/PENDING only; releases the bay and promotes the waitlist |
| POST | `/api/reservations/:id/extend` | `{newDeparture}` → `{approved:true, quote, extensionTotalTetri}` or `{approved:false, reason:'CONFLICT' \| 'DEMAND', message}` |
| POST | `/api/waitlist/:id/respond` | `{accept}` — converts an OFFERED hold into CONFIRMED, or declines and offers to the next |

### Reservation rules (goal `reserve`)

| Code | Stage | Rule |
|---|---|---|
| RB-01/02 | Eligibility | active account; role in {STUDENT, STAFF, PROFESSOR, GUEST, ORGANIZER} |
| RB-03/04 | Vehicle | vehicle owned by requester; verified |
| RB-05 | Interval | `arrival ≥ now − 5 min`; `15 min ≤ duration ≤ 10 h`; `departure ≤ now + 14 d` (all configurable) |
| RB-06 | Fairness | one active reservation per person |
| RB-07 | Fairness | vehicle not booked in an overlapping interval |
| RB-08 | Space type | ACCESSIBLE ⇒ user or vehicle holds an accessible permit |
| RB-09 | Space type | EV ⇒ `vehicle.is_ev` |
| RB-10 | Space type | EV ⇒ charger `OPERATIONAL` |
| RB-11 | Availability | `base_status = AVAILABLE` |
| RB-12 | VIP | VIP-designated bay ⇒ only its holder (or admin) |
| RB-13 | Guest | GUEST ⇒ active invitation covering the interval and quota |
| RB-14 | Policy | `block_unpaid_users` ⇒ unpaid balance = 0 |
| RB-15 | Availability | no CONFIRMED/CHECKED_IN/PENDING reservation overlapping `[arrival, departure)` |

## Gate

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/gate/entry` | `{plate, confidence?, method: ANPR\|QR\|MANUAL\|OVERRIDE, qrToken?, reason?}` → decision + trace (+ session, route, simulated gate). `OVERRIDE` requires ADMIN and a reason ≥5 chars. |
| POST | `/api/gate/exit` | `{plate, paymentOutcome: success\|fail}` → price breakdown, payment result, space release, optional waitlist offer |
| POST | `/api/gate/scan` | logs an ANPR observation without gate action (secondary-verification flow) |
| POST | `/api/ai/plate-scan` | Bayesian posterior for a recognition result |
| POST | `/api/sessions/:id/settle` | pays an UNPAID session and clears the balance |

Decision values: `ALLOW`, `DENY`, `REQUIRE_SECONDARY`, `REQUIRE_MANUAL`. Only `ALLOW` mutates state, and it does so in one transaction.

### Entry rules (goal `entry`)

RB-20 plate grammar · RB-21 confirmed reservation exists · RB-22 status CONFIRMED · RB-23 arrival window (early/grace) · RB-24 plate matches reservation vehicle · RB-25 bay still available · RB-26 confidence gate (auto ≥0.95, secondary 0.80–0.95, manual <0.80).

## Events, VIP, admin

| Method | Route | Auth | Purpose |
|---|---|---|---|
| GET / POST | `/api/events` | user / ORGANIZER, ADMIN | list / create `{title, startsAt, endsAt, attendees, expectedVehicles, vipRequired}` |
| GET | `/api/events/capacity?from&to&vehicles` | user | free bays in window (general + operational EV), allocatable, unaccommodated, protected confirmations |
| POST | `/api/events/:id/allocate` | ORGANIZER, ADMIN | creates PENDING holds for up to `expectedVehicles` free bays, designates VIP bays; never touches confirmed reservations; reports shortfall |
| POST | `/api/events/:id/guests` | ORGANIZER, ADMIN | add guest name/plate with invite code |
| POST / DELETE | `/api/admin/vip/:code` | ADMIN | designate (`{note, until, reservationId?}`) / release VIP |
| POST | `/api/admin/spaces/:code` | ADMIN | `{baseStatus, chargerStatus}` — maintenance / charger state |
| POST | `/api/admin/tariffs` | ADMIN | `{category, hourlyRateTetri}` |
| POST | `/api/admin/periods/:id` | ADMIN | `{startMin, endMin, multiplierBp}` |
| POST | `/api/admin/bands/:id` | ADMIN | `{minPct, maxPct, multiplierBp}` |
| POST | `/api/admin/settings` | ADMIN | whitelisted config keys (grace, cap, thresholds, weights, minimum billing…) |
| POST | `/api/admin/clock` | ADMIN | `{shiftMs}` / `{set}` / `{reset}` — simulation clock |
| POST | `/api/admin/retrain` | ADMIN | retrains ML models on current history |
| POST | `/api/admin/reset-demo` | ADMIN | clears operational tables, resets clock and balances |
| GET | `/api/admin/audit`, `/camera`, `/gate` | ADMIN | logs (last 200 / 100 / 100) |

## AI endpoints

| Method | Route | Returns |
|---|---|---|
| GET | `/api/ai/search?space=P12` | A* route from gate, BFS exploration counts, nearest available bay, lot layout |
| GET | `/api/ai/knowledge` | rule catalogue with codes, stages, effects, bilingual messages |
| POST | `/api/ai/knowledge/evaluate` | `{goal:'reserve'\|'entry', vehicleId?, spaceCode?, from?, to?, plate?, confidence?}` → decision + full trace (for `entry` it runs the real gate logic in silent mode) |
| POST | `/api/ai/uncertainty` | `{confidence, formatOk, matchesReservation, category?, hoursToLecture?, pastNoShows?, leadTimeH?}` → plate posterior + evidence LRs, no-show probability + contributions + interval |
| POST | `/api/ai/optimize` | `{from, to, requests?}` → min-cost max-flow assignment, unassigned ids, optimizer vs FCFS baseline metrics (utilisation, fairness, waiting penalty, score) |
| GET | `/api/ai/forecast` | occupancy at +30/+60/+120 min with bands, 13-point curve, departures, expected durations, model metrics, lecture times |
| POST | `/api/ai/nlp` | `{text}` → `{parse:{intent, confidence, lang, slots, entities}, action, reply:{en, ka}}` |

## Pricing rules

`P = min(cap, Round(Σᵢ (Mᵢ / 60) · R꜀ · Tᵢ · Dᵢ + E, 2))`

- `Mᵢ` minutes inside period *i* (periods may wrap midnight), `R꜀` category rate, `Tᵢ` period multiplier (bp), `Dᵢ` forecast-demand band multiplier (bp), `E` EV charging minutes × EV rate.
- Arithmetic: integer tetri, BigInt numerator/denominator, round-half-up; `cap` default 800 tetri.
- Booking locks `tariff_snapshot` (rates, periods, bands, demand bp) and `quoted_total`.
- Extension: extra interval priced with the current tariff and current forecast; original interval unchanged.
- Exit: locked snapshot for `[entry, planned departure]` + stored extension quotes + overstay at the current tariff + minimum billable minutes (default 15, configurable) — then the cap is applied to the whole visit.
- Early departure recomputes the locked interval on the actual minutes.
