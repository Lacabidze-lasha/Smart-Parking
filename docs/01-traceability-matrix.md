# Requirements traceability matrix

Master specification (14 parts) → implementation → verification.
Status: **Implemented** = code + automated or browser evidence; **Configurable** = parameter owned by the administrator.

| # | Requirement (spec part) | Implementation | Verification |
|---|---|---|---|
| 1.1 | University, 39 spaces, ~1,000 people, scarcity (≈4.7 spaces / 100) | `public/js/app.js` login hero; `lib/db.mjs` seed | UI |
| 1.2 | Objectives: intelligent, fair, predictable allocation | Rule engine + optimizer + waiting list (`lib/kb.mjs`, `lib/ai/optimizer.mjs`, `lib/service.mjs`) | AC-04, AC-12, AC-21, AC-22 |
| 2.1 | Exact inventory 34 general + 3 EV + 2 accessible | `seed()` in `lib/db.mjs`: P01–P34, EV01–EV03, ACC01–ACC02 | **AC-01** |
| 2.2 | Eligibility: EV bay ⇐ electric vehicle | `RB-09` | **AC-02** |
| 2.3 | Accessible bay ⇐ verified permit | `RB-08` | **AC-03** |
| 2.4 | VIP = temporary designation of a general bay, admin only, auto-release | `designateVip()`, `housekeeping()`, `RB-12`, `spaces.vip_until` | **AC-19** |
| 2.5 | Broken EV charger not advertised as operational | `spaces.charger_status`, `RB-10`, `decorateSpaces()` | **AC-14** |
| 3.1 | Actors: student, staff, professor, guest, organizer, admin/security | `users.role`, `requireRole()`, demo accounts | UI, AC-20 |
| 3.2 | Guest requires invitation | `invitations` table, `RB-13` | seed + preview trace |
| 4.1 | Availability search, compatibility, no imaginary reservations | `listAvailableOptions()`, `previewReservation()`, waiting list | AC-04, AC-12 |
| 4.2 | No double booking, atomic commit | SQLite `BEGIN IMMEDIATE` in `tx()`, re-check inside transaction | **AC-04, AC-21** (24 parallel attempts) |
| 4.3 | One active reservation per person; vehicle can't overlap | `RB-06`, `RB-07` | **AC-18** |
| 4.4 | Alternatives (time window / bay) when full | `suggestAlternatives()` | UI reserve flow |
| 5.1 | Strict access: no confirmed reservation → no entry | `RB-21`/`RB-22`; gate is the only writer of sessions | **AC-05, AC-06** |
| 5.2 | Plate must match the reservation | `RB-24` | **AC-06** |
| 5.3 | Camera recognition via uploaded photo (no hardware) | `public/js/neural.js` (MLP trained in browser), `/api/gate/entry` | browser run: 98.3% `AA-123-BB` → ALLOW |
| 5.4 | Low confidence → QR / manual verification, never auto-open | `RB-26`, `unc.platePosterior`, `/api/gate/entry` method QR | **AC-15** |
| 5.5 | Space unexpectedly occupied → deny + alert | `RB-25`, audit `SPACE_ANOMALY_ALERT` | code path |
| 5.6 | Admin emergency override, audited, reason required | `method: 'OVERRIDE'`, `gate_events.override`, audit `GATE_OVERRIDE` | **AC-20** |
| 5.7 | Gate simulated; one vehicle per cycle | `decision.gate {open, closeAfterSeconds, simulated:true}` | UI + AC-07 |
| 6.1 | Individual expected departure per reservation (no fixed durations) | `reservations.departure_ts` | AC-07…AC-10 |
| 6.2 | Extension: same space, no conflicting booking, predicted demand, re-price | `extendReservation()` | **AC-09** |
| 6.3 | No-show expiry after grace period; bay released; waitlist offered | `housekeeping()`, `promoteWaitlist()` | **AC-08, AC-12** |
| 6.4 | Actual duration from real entry/exit timestamps; early departure cheaper | `gateExit()`, `closeSession()` | **AC-10** |
| 6.5 | Overstay flagged and billed at current tariff | `closeSession()` `overstay` part | code + UI |
| 7.1 | Category rates, editable, not hard-coded | `tariffs` table, `/api/admin/tariffs` | **AC-16** |
| 7.2 | Hourly tariffs by time of day, split by actual minutes | `splitByPeriod()` in `lib/pricing.mjs` | **AC-23** |
| 7.3 | Demand multiplier from forecast occupancy, configurable bands | `demand_bands`, `occupancyPctFor()` | AC-22, AI Lab ML tab |
| 7.4 | **8.00 GEL ceiling** on the whole visit incl. EV, backend-enforced | `quote()` `Math.min(cap, …)`, `capApplied` | **AC-11** |
| 7.5 | Quote shown before confirm, locked for the confirmed interval | `tariff_snapshot`, `quote_json`, `quoted_total` | AC-23, UI |
| 7.6 | Decimal arithmetic | integer tetri + BigInt rational rounding (`roundHalfUp`) | `lib/pricing.mjs` |
| 8.1 | Lecture start times as forecast features | `LECTURES` in `lib/ai/ml.mjs`, seeded history | AC-22 (ML metrics) |
| 8.2 | Event module: date, attendees, **expected vehicles**, VIP, guest plates | `events`, `event_guests`, `/api/events*` | **AC-13** |
| 8.3 | Event allocation never removes confirmed reservations; shortfall reported | `eventCapacity()`, `allocateEvent()` | **AC-13** |
| 9.1 | BPMN A — reservation & entry; BPMN B — session/extension/exit | `docs/02-bpmn.md`, `Workflows` view | UI |
| 9.2 | Exception paths: timer, cancel, no-show, error, manual verification, maintenance, overstay | `housekeeping()`, `cancelReservation()`, gate `REQUIRE_*`, `RB-10`, `closeSession()` | AC-08, AC-12, AC-15 |
| 10.1 | Search (BFS/A*) over real lot graph | `lib/ai/search.mjs`, `/api/ai/search`, used in allocation & route map | AC-22 |
| 10.2 | Knowledge representation + explainable rejection | `lib/kb.mjs` (28 rules), `/api/ai/knowledge`, trace on every decision | AC-01…AC-15, AC-22 |
| 10.3 | Uncertainty (Bayesian plate posterior, no-show prior, forecast interval) | `lib/ai/uncertainty.mjs`, `/api/ai/uncertainty` | AC-15, AC-22 |
| 10.4 | Optimization (constrained allocation, weights w1..w4) | `lib/ai/optimizer.mjs` min-cost max-flow, `/api/ai/optimize` | AC-22 |
| 10.5 | Machine learning (occupancy +30/60/120, duration, no-show) | `lib/ai/ml.mjs` GBDT + logistic regression, trained on 70-day history | AC-22 (AUC, MAE), ML tab |
| 10.6 | Neural network plate recognition from uploaded photo | `public/js/neural.js` (784→48→33 MLP, in-browser training + segmentation) | browser run, Neural tab |
| 10.7 | Bilingual NLP assistant, never bypasses validation | `lib/ai/nlp.mjs`, `/api/ai/nlp` handler in `server.mjs` | AC-22, NLP tab |
| 11.1 | Modular architecture, database, state machines | `docs/04-architecture.md`, `docs/03-database-schema.md` | — |
| 11.2 | Reservation states PENDING/CONFIRMED/CHECKED_IN/COMPLETED + CANCELLED/EXPIRED/NO_SHOW/REJECTED | `CHECK` constraint on `reservations.status` | AC-08, AC-12 |
| 11.3 | Space status derived from occupancy/maintenance/reservations | `spaceDerived()`, `decorateSpaces()` | AC-12, AC-17 |
| 12.1 | Admin dashboard: monitoring, reservations, security, pricing, analytics, events, audit | `views-admin.js` tabs | UI |
| 12.2 | Admin can configure tariffs, bands, periods, caps, grace, thresholds | `/api/admin/*`, `tabPricing`, `tabSettings` | AC-16, AC-19 |
| 13.1 | Role-based access, admin routes protected | `server.mjs` guard (`/api/admin` → ADMIN), `requireRole()` | AC-20 |
| 13.2 | Audit logs for administrative and security events | `audit()` in `lib/db.mjs`; `Audit log` tab | AC-20 |
| 13.3 | Simulated integrations clearly labelled | `demoMode`, `simulated` flags, `demo-tag` badges | UI |
| 13.4 | Unpaid balance recorded, bay still released | `closeSession()` fail path, `settleUnpaid()` | **AC-17** |
| 14.1 | Acceptance tests (spec list) | `tests/acceptance.test.mjs` | **23/23 pass** |
| 14.2 | Concurrency stress | AC-21: 24 parallel requests on one bay | pass |
| 14.3 | 10-minute demonstration | `README.md` → demo script | — |
| 14.4 | Bilingual KA/EN, light/dark, responsive | `public/js/i18n.js`, `styles.css` | UI |

## Assumptions explicitly not invented as policy

| Missing information (spec §14) | Handling in this build |
|---|---|
| Real parking geometry, entrance, camera placement | Indicative lot graph in `lib/ai/search.mjs`; every map carries "indicative layout — site survey required" |
| University priority policy | Configurable optimizer weights (40/25/20/15) + waiting-list priority formula; no hidden priority |
| Approved category tariffs | Editable seed defaults: student 1.50, professor 2.00, staff 2.50, guest 4.00 GEL/h (not claimed optimal) |
| Real historical data | 70 days of seeded, deterministic simulated history; model retrains on live data later |
| Privacy policy for plate images / retention | No image bytes are uploaded or stored — only the recognised text, confidence and decision are logged |
