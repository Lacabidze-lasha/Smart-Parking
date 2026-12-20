# System architecture

```
Browser (single-page app, ES modules, no build step)
  public/index.html · styles.css · js/app.js (shell, router)
    views-main.js   overview · map · reserve · reservations · gate & ANPR · exit billing
    views-admin.js  admin tabs · events · workflows
    views-ai.js     AI Lab (7 panels)
    neural.js       MLP OCR: training + plate segmentation (client-side)
    core.js / i18n.js  state, fetch client, formatting, KA/EN dictionary
                 │  JSON over HTTP  (Bearer token)
                 ▼
Node 24 HTTP server  server.mjs  (port 8000)
  ├─ static files (public/)          ├─ auth: HMAC-signed stateless token
  ├─ route table → service functions ├─ error envelope { error, rule, detail{en,ka} }
  └─ NLP assistant orchestrator (calls the same services)
                 │
        Business layer  lib/
          service.mjs     reservations, extensions, waitlist, gate, exit billing,
                          events, VIP, admin, dashboard, analytics, AI endpoints
          kb.mjs          28 declarative rules (RB-xx) + evaluator with trace
          pricing.mjs     decimal/​integer-tetri tariff engine, cap, period split
          db.mjs          schema, seed, clock, config, audit, transactions
        AI layer  lib/ai/
          search.mjs      lot graph, BFS nearest feasible bay, A* route
          optimizer.mjs   min-cost max-flow batch allocation + fairness metrics
          uncertainty.mjs Bayesian plate posterior, naive-Bayes no-show, forecast band
          ml.mjs          GBDT occupancy/duration + logistic no-show, trained at start-up
          nlp.mjs         bilingual intent + slot parser
                 │
        SQLite  data/parking.db (WAL, BEGIN IMMEDIATE transactions)
```

## Design decisions

| Decision | Reason |
|---|---|
| Zero npm dependencies (Node stdlib + `node:sqlite`) | Reproducible offline demo; no supply-chain or build failures during defence |
| Vanilla SPA modules instead of a bundler | “Save file → refresh” iteration; the whole UI is inspectable; fonts bundled locally |
| Synchronous SQLite behind `BEGIN IMMEDIATE` | Removes double-booking at the storage layer instead of trusting the UI — AC-04 / AC-21 |
| Rules as data (`kb.mjs`) | One definition of every policy, returned as an explanation trace; reservation, gate and NLP all consult it |
| Pricing as pure functions with BigInt rationals | Exact tetri arithmetic, deterministic tests, no float drift; the 8.00 GEL cap is applied in one place |
| Quote snapshot on the reservation | Confirmed interval never changes retroactively; extensions and overstay are priced separately at the then-current tariff |
| AI never writes state | Search/ML/NN/NLP only produce inputs; `service.mjs` validates and writes. The NLP assistant calls `createReservation()` like any UI action |
| Neural OCR in the browser | No Python/OpenCV runtime; photos stay on the device (privacy) and the network is demonstrably trained in front of the audience |
| Clock shift in `config` | Lets the demo (and tests) exercise grace periods, no-shows, extensions and overstay without waiting |
| Simulated integrations flagged in the data model | `stats.simulated = {gate, payment, anpr, cameras}` and explicit “Simulated / Demo mode” badges |

## Request lifecycle (entry example)

1. `POST /api/gate/entry {plate, confidence, method}` with token.
2. `gateEntry()` → `housekeeping()` (expire no-shows/offers/VIP) → parse plate → find reservation by plate (`reservationForPlate`) → `kb.evaluate('entry', ctx)`.
3. KB returns `ALLOW`, `DENY` (with rule code + bilingual message) or `REQUIRE_SECONDARY` / `REQUIRE_MANUAL`.
4. Only on `ALLOW`: transaction → reservation `CHECKED_IN`, `parking_sessions` row `ACTIVE`, gate event, camera event, audit.
5. Response carries decision, trace, session, route (A* path) and simulated gate payload.

## AI components in the flow

| Direction | Where it is used | Where it is not allowed |
|---|---|---|
| Search | candidate bay ordering in `createReservation`, route map at gate, AI Lab | cannot choose an incompatible bay (filter happens before) |
| Knowledge | every reservation, extension, entry decision | — it *is* the gatekeeper |
| Uncertainty | RB-26 confidence gate; no-show risk shown before booking; forecast bands | cannot open the gate or confirm a booking |
| Optimization | batch allocation demo + fair ordering weights | cannot violate hard constraints (edges only exist for legal pairs) |
| ML | forecast occupancy → demand multiplier; expected duration; no-show prior | cannot override the cap or capacity |
| Neural network | turns an uploaded image into `{plate, confidence}` | result is only an input to RB-20/RB-26 |
| NLP | parses a sentence into intent + slots for the assistant | calls the normal service; never writes or authorises |

## Demo mode vs production mode

| Concern | Demo (this build) | Production |
|---|---|---|
| ANPR | uploaded photo → in-browser MLP | fixed cameras / LPR service → same `gateEntry()` API |
| Barrier | simulated gate object | gate controller relay behind the same decision |
| Payment | `SIMULATED_POS` success/fail | PSP API; the same `payments` row and rules |
| Identity | demo accounts (`demo1234`) | university SSO / LDAP |
| History | seeded 70 days | real anonymised records; `npm run retrain` via admin |
| Database | local SQLite file | PostgreSQL with an exclusion constraint on `(space_id, tsrange)` as a second line of defence |

## Security and privacy safeguards

- Signed tokens (HMAC-SHA256 over user id with a per-install secret); admin-only routes guarded centrally in `server.mjs`.
- Passwords stored as salted SHA-256 (demo accounts; a real deployment must use Argon2/bcrypt).
- Input validation on every endpoint; SQL exclusively through prepared statements.
- Rate/abuse surface: no file uploads to the server (images processed client-side), so no upload attack surface.
- Audit log covers logins, reservations, gate decisions, overrides, tariff and settings changes, VIP, maintenance, resets.
- Personal data minimisation: plates and decisions only; no photographs retained.
