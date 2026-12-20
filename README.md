# CU Smart Parking — Caucasus University

Working web application for the **39-space** campus parking problem (~1,000 people, ≈4.7 spaces per 100).
Node 24 + SQLite backend with all business rules enforced server-side, and a bilingual
(Georgian / English), light/dark, responsive frontend. Seven AI directions are implemented as
working components of the product, not as demo pages.

## Run

```bash
cd "Desktop/AIs/Hermes Projects/Smart Parking"
node --no-warnings server.mjs        # → http://localhost:8000
# or
npm start
```

No dependencies to install (Node ≥ 22.5 for the built-in `node:sqlite`). The database and seed are
created on first start in `data/parking.db`; delete that file to reset.

Demo accounts (password `demo1234` for all):

| Email | Role | Notes |
|---|---|---|
| `admin@cu.edu.ge` | ADMIN | dashboard, tariffs, VIP, override, clock simulation |
| `security@cu.edu.ge` | ADMIN | security officer view |
| `organizer@cu.edu.ge` | ORGANIZER | creates events, allocates bays |
| `prof.kavtaradze@cu.edu.ge` | PROFESSOR | vehicle `PR-500-PR` |
| `staff.tsiklauri@cu.edu.ge` | STAFF | vehicle `ST-600-ST` |
| `student.nino@cu.edu.ge` | STUDENT | `AA-123-BB` (petrol) and `EV-770-EV` (electric) |
| `student.mariam@cu.edu.ge` | STUDENT | accessible permit, `CC-789-DD` |
| `guest.giorgi@cu.edu.ge` | GUEST | invitation `GUEST-2026-001`, `DD-321-EE` |
| `student4…student10@cu.edu.ge` | STUDENT | extra accounts for concurrency tests |

## Test

```bash
npm test          # 23/23 acceptance tests (spec §12 + concurrency stress), temp DB, port 8123
```

## What is implemented

| Area | Behaviour |
|---|---|
| Inventory | 34 general `P01–P34`, 3 EV `EV01–EV03` (EV03 charger fault), 2 accessible `ACC01–ACC02` |
| Rules | 28 declarative rules (`RB-xx`) with an explanation trace on every decision |
| Reservations | atomic create (no double booking), one active per person, waiting list with timed offers, alternatives |
| Pricing | per-minute period split × category rate × time multiplier × demand multiplier + EV, integer-tetri arithmetic, **8.00 GEL cap**, locked quote, extension re-pricing, minimum billable minutes (configurable, 15) |
| Gate | ANPR confidence gate (auto / QR / manual), plate match, arrival window, QR fallback, audited admin override, simulated barrier |
| Sessions | actual duration, early departure, extensions, overstay, simulated payment success/fail, unpaid balance, waitlist promotion |
| Events | capacity check, allocation of general + operational EV bays, VIP designations, shortfall reporting |
| Admin | space maintenance / charger state, VIP tools, tariffs / periods / bands editors, settings, analytics, audit log, camera & gate logs, simulation clock, retrain, reset |
| AI Lab | Search (BFS/A*), Knowledge base, Uncertainty (Bayes), Optimization (min-cost max-flow), Machine learning (GBDT + logistic), Neural networks (in-browser MLP OCR), NLP assistant |
| UX | Georgian ⇄ English (full dictionary), light ⇄ dark, responsive sidebar/layout, bundled fonts (offline) |

## Project layout

```
Smart Parking/
├─ server.mjs              HTTP server: static SPA + JSON API + NLP assistant orchestrator
├─ lib/
│  ├─ db.mjs               schema, seed (39 spaces, history), clock, config, audit, transactions
│  ├─ kb.mjs               rule engine (reserve / entry rules, bilingual messages, trace)
│  ├─ pricing.mjs          tariff engine (BigInt rationals, period split, demand bands, cap)
│  ├─ service.mjs          reservation, waitlist, gate, session, events, VIP, admin, analytics
│  └─ ai/
│     ├─ search.mjs        lot graph, BFS, A*
│     ├─ optimizer.mjs     min-cost max-flow allocation + metrics
│     ├─ uncertainty.mjs   plate posterior, naive-Bayes no-show, forecast bands
│     ├─ ml.mjs            GBDT occupancy/duration + logistic no-show (trained from history)
│     └─ nlp.mjs           bilingual intent/slot parser
├─ public/
│  ├─ index.html, styles.css, fonts.css, fonts/
│  └─ js/ app.js (shell), core.js, i18n.js, views-main.js, views-admin.js, views-ai.js, neural.js
├─ tests/acceptance.test.mjs
├─ docs/ 01…06 (traceability, BPMN, schema, architecture, API, plan)
└─ data/parking.db         runtime database (WAL)
```

Documentation: [01 traceability](docs/01-traceability-matrix.md) · [02 BPMN](docs/02-bpmn.md) ·
[03 database](docs/03-database-schema.md) · [04 architecture](docs/04-architecture.md) ·
[05 API](docs/05-api-spec.md) · [06 plan & status](docs/06-implementation-plan.md)

## 10-minute demonstration script

| Time | Step |
|---|---|
| 0:00–1:00 | Login screen: 39 spaces, 1,000 people, 4.7 per 100; sign in as `student.nino`. Overview: KPIs, map, forecast with confidence. |
| 1:00–2:00 | Roles: show the demo-account list (student/staff/professor/guest/organizer/admin); switch language to ქარ and back; toggle dark mode. |
| 2:00–3:30 | **Reserve**: pick `AA-123-BB`, 13:00–16:00 → *Preview & price*: rules trace, recommended bay, period-split quote, demand multiplier, 8.00 GEL ceiling; confirm → QR + code. Then repeat with the EV vehicle on `EV03` to show the charger-fault rejection. |
| 3:30–5:00 | **Gate & ANPR**: *Train model* (~6 s, in-browser), *Use a generated sample*, *Read plate from photo* → plate + per-glyph confidences flow into the confidence slider → *Verify plate & request gate* → ALLOW, session, route to bay. |
| 5:00–6:00 | Unauthorised entry: type `ZZ-999-ZZ` or a plate without a reservation → DENY with rule (RB-21). Lower the confidence slider to 0.86 → SECONDARY (QR); paste the reservation QR token → ALLOW. |
| 6:00–7:00 | **My Reservations** → *+30m* extension → new quote; conflict case: second user books the same bay after your departure, extension is refused (CONFLICT). |
| 7:00–8:00 | **Exit & billing** tab → exit with payment success → actual duration, breakdown, cap; repeat with payment failure → UNPAID balance, bay released (Admin → spaces shows it free). |
| 8:00–9:30 | **Admin** (sign in as `admin@cu.edu.ge`): spaces/VIP/maintenance, pricing editors, audit log, clock simulation (+15 min → no-show, waitlist offer). **AI Lab**: Search route, Knowledge trace, Uncertainty posteriors, Optimization vs FCFS, ML forecast + metrics, NLP assistant (EN + KA). |
| 9:30–10:00 | Events: create a 60-vehicle conference → capacity shows 36 allocatable / 24 unaccommodated, confirmed reservations untouched. Close: capacity optimization result and the 39-space limit. |

Tip: Admin → *Simulation* has **+15 min / +1 hour / Reset clock**, which drives no-show, offer-expiry, overstay and VIP-release live during the demo.

## Simulated vs real

Simulated (labelled in the UI): barrier opening, payment, camera capture (photos are processed in the
browser), demo identities. Real: database, rule enforcement, reservations, waiting list, sessions,
pricing, events, audit, AI models.

## Assumptions

See the “Assumptions explicitly not invented as policy” table in
[docs/01-traceability-matrix.md](docs/01-traceability-matrix.md): lot geometry is indicative,
tariff amounts are editable defaults, priority weights are configurable, history is simulated,
and no plate images are uploaded or stored.
