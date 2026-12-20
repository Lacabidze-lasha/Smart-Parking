# Database schema and integrity rules

Engine: **SQLite** via Node's built-in `node:sqlite` (`data/parking.db`, WAL mode, foreign keys ON).
Schema and seed live in `lib/db.mjs`. All timestamps are epoch milliseconds. Money is integer **tetri** (1 GEL = 100 tetri).

## Tables

| Table | Purpose | Key columns |
|---|---|---|
| `users` | actors | `role` ∈ STUDENT, STAFF, PROFESSOR, GUEST, ORGANIZER, ADMIN; `category` (tariff key); `accessible_permit`; `unpaid_balance_tetri` |
| `invitations` | guest authorisation | `code`, `user_id`, `valid_from`, `valid_to`, `max_spaces`, `status` |
| `vehicles` | registered vehicles | `user_id`, `plate`, `normalized_plate`, `vehicle_type`, `is_ev`, `accessible_permit`, `verified` |
| `spaces` | 39 physical bays | `code` (P01–P34, EV01–EV03, ACC01–ACC02), `kind`, `zone`, `x`, `y`, `base_status`, `charger_status`, `vip_until`, `vip_note`, `vip_reservation_id` |
| `reservations` | booking record + locked quote | `code`, `user_id`, `vehicle_id`, `space_id`, `arrival_ts`, `departure_ts`, `status`, `category`, `quoted_total`, `quote_json`, `tariff_snapshot`, `qr_token`, `access_token`, `source`, `event_id` |
| `extensions` | approved/rejected extensions | `reservation_id`, `old_departure`, `new_departure`, `delta_tetri`, `quote_json`, `status` |
| `parking_sessions` | physical stay | `reservation_id`, `vehicle_id`, `space_id`, `entry_ts`, `exit_ts`, `planned_departure`, `status`, `entry_method`, `entry_confidence`, `amount_due`, `amount_paid`, `payment_status`, `price_json`, `overstay`, `override_reason` |
| `payments` | simulated payments | `session_id`, `amount_tetri`, `status` ∈ PAID_SIMULATED, FAILED, UNPAID, `reference` |
| `tariffs` | category rates | `category` PK, `hourly_rate_tetri`, `active` |
| `tariff_periods` | time-of-day multipliers | `start_min`, `end_min` (minutes of day, may wrap midnight), `multiplier_bp` (10000 = ×1.00) |
| `demand_bands` | forecast-occupancy bands | `min_pct`, `max_pct`, `multiplier_bp`, `label` |
| `events` | conferences | `title`, `starts_at`, `ends_at`, `attendees`, `expected_vehicles`, `vip_required`, `status` |
| `event_guests` | guest list / holds | `event_id`, `name`, `plate`, `invite_code`, `reservation_id`, `status` |
| `waitlist` | overflow queue | `user_id`, `vehicle_id`, `requested_from`, `requested_to`, `priority_score`, `status` ∈ WAITING, OFFERED, FULFILLED, EXPIRED, DECLINED; `offered_reservation_id`, `offer_expires_at` |
| `gate_events` | barrier decisions (in/out) | `direction`, `plate`, `decision`, `reason`, `reservation_id`, `session_id`, `override`, `actor_id` |
| `camera_events` | ANPR observations | `source`, `plate_text`, `confidence`, `secondary_required`, `decision`, `reason`, `image_ref`, `model` |
| `ai_predictions` | reserved for stored forecasts | `kind`, `payload_json`, `confidence` |
| `audit_logs` | who did what | `actor_id`, `actor_name`, `action`, `entity`, `entity_id`, `detail_json` |
| `config` | runtime settings | `key` → `value` (grace minutes, cap, thresholds, optimizer weights, clock shift) |

## Relationships

```
users 1─* vehicles 1─* reservations *─1 spaces
users 1─* reservations 1─1 parking_sessions 1─* payments
reservations 1─* extensions
reservations *─1 events          (event holds)
users 1─* waitlist *─0..1 reservations (offer)
spaces 1─* reservations          (overlap-protected per bay)
```

## Integrity rules

1. **No double booking** — `createReservation()` runs inside `BEGIN IMMEDIATE` and re-evaluates every rule (including `RB-15` overlap) *inside* the transaction before inserting. Node's synchronous `node:sqlite` driver serialises transactions in one process, so two concurrent HTTP requests cannot both commit. Verified by AC-04 and AC-21 (24 parallel attempts on one bay).
2. **One active reservation per person / vehicle** — `RB-06`, `RB-07` (query for CONFIRMED, CHECKED_IN or PENDING rides with `departure_ts > now`).
3. **Reservation status domain** — `CHECK(status IN ('PENDING','CONFIRMED','CHECKED_IN','COMPLETED','CANCELLED','EXPIRED','NO_SHOW','REJECTED'))`.
4. **Space status is derived, never edited** — `spaceDerived()`: `OUT_OF_SERVICE` > active session → `OCCUPIED` > CONFIRMED/CHECKED_IN overlapping now → `RESERVED` > `AVAILABLE`. Only `base_status` (maintenance) and `charger_status` are stored.
5. **No retroactive price changes** — `reservations.tariff_snapshot` freezes rates, periods, bands and the demand multiplier at booking; `quote_json` freezes the line-by-line breakdown. Extensions carry their own quote in `extensions.quote_json`; overstay is priced with the current tariff at exit.
6. **Cap enforcement** — `pricing.quote()` always returns `min(cap, raw)`; `closeSession()` sums raw parts and caps again, so no path can exceed 8.00 GEL.
7. **Payment failure does not keep a bay occupied** — the session is closed (`CLOSED_UNPAID`), `users.unpaid_balance_tetri` is incremented, the bay is free (status is derived from the absence of an ACTIVE session) and the waitlist is promoted.
8. **Audit trail** — every reservation, gate, pricing, VIP, space, settings, override, no-show, waitlist and admin action writes to `audit_logs` (actor, action, entity, JSON detail). Admin login is audited separately.
9. **Images not stored** — `camera_events.image_ref` holds only a client-side label (e.g. file name); no photo bytes reach the server.

## Indexes

`idx_res_space_time (space_id, arrival_ts, departure_ts)` — overlap queries.
`idx_res_user`, `idx_res_vehicle` — active-reservation and vehicle-conflict checks.
`idx_vehicles_plate (normalized_plate)` — gate lookup by plate.
