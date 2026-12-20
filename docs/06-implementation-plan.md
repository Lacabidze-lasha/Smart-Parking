# Implementation plan and status

Phases follow the order required by the mandatory instructions (critical functionality
first, each phase verified before the next). “Verified” means covered by
`tests/acceptance.test.mjs` and/or an observed browser run.

| Phase | Deliverable | Status | Evidence |
|---|---|---|---|
| 0 | Requirements traceability, BPMN models, schema, architecture, API spec | done | `docs/01`–`docs/06` |
| 1 | Database, accounts, roles, 39-space inventory, tariffs, 70-day history seed | done | AC-01, seed in `lib/db.mjs` |
| 2 | Rule engine (RB-01…RB-15) + reservation/allocator + waiting list | done | AC-02, AC-03, AC-04, AC-12, AC-18, AC-21 |
| 3 | Dynamic pricing: period split, demand multiplier, exact arithmetic, 8 GEL cap, quote lock | done | AC-11, AC-16, AC-23 |
| 4 | Gate entry (ANPR confidence gate, QR, override, audit), sessions, exit billing, no-show/expiry housekeeping, unpaid path | done | AC-05…AC-10, AC-15, AC-17, AC-20 |
| 5 | Admin dashboard (monitoring, security, pricing, settings, analytics, audit, clock), event management, VIP | done (UI partially re-verified) | AC-13, AC-19, AC-20; tabs written in `views-admin.js` |
| 6 | Neural plate recognition (in-browser MLP + segmentation + sample generator) | done | browser: 97.0% held-out / 100% plate-style, `AA-123-BB` at 98.3% → gate ALLOW |
| 7 | Seven AI components wired into services and exposed in the AI Lab | done | AC-22; AI Lab tabs exercised in browser |
| 8 | Bilingual KA/EN, light/dark, responsive, demo script, retrain/reset tooling | UI done; final pass pending | `i18n.js`, `styles.css`; language toggle not yet clicked through |

## Test coverage map

| Spec acceptance criterion | Test |
|---|---|
| 34 general / 3 EV / 2 accessible | AC-01 |
| Normal vehicle requests EV bay → rejected | AC-02 |
| Unauthorised user requests accessible bay → rejected | AC-03 |
| Two users reserve same bay simultaneously → only one succeeds | AC-04 |
| Arrives without reservation → gate closed | AC-05 |
| Incorrect plate → gate closed | AC-06 |
| Valid reservation → entry authorised | AC-07 |
| Late arrival → grace then no-show | AC-08 |
| Extension with conflict → rejected | AC-09 |
| Early departure → charged by actual stay | AC-10 |
| Price above 8 GEL → final amount 8 GEL | AC-11 |
| No-show → space released (and offered) | AC-12 |
| Conference demand exceeds capacity → shortfall | AC-13 |
| EV charger unavailable → not advertised as charging | AC-14 |
| Confidence insufficient → secondary verification | AC-15 |
| Admin changes tariff → backend applies it | AC-16 |
| Payment API absent → simulated payment works | AC-17 |
| One active reservation per person / vehicle | AC-18 |
| VIP bay protected, returns to pool | AC-19 |
| Override requires reason and is audited | AC-20 |
| Concurrent-booking stress (24 parallel) | AC-21 |
| All seven AI components compute for real | AC-22 |
| Period splitting, locked quote, cap math | AC-23 |

## Known gaps / next steps

1. Restart the server after the `aiOptimize` payload fix (returns the full request list), then re-check the **Optimization** tab in the AI Lab.
2. Re-verify the **Admin** panel signed in as `admin@cu.edu.ge` (tab strip, spaces table, VIP designate, pricing editors, settings save, analytics fetch, audit list, clock shift) — previously only inspected as a student.
3. Spot-check **Events** (create → capacity → allocate → shortfall) and **Workflows**, then click through **KA** and **dark mode**, and a narrow viewport.
4. Optional polish: redraw the last NN sample after the gate view re-renders; draw aisle grid lines in the route map; add `aria-label`s to icon-only buttons.
5. Documentation cross-links were written before final UI checks — keep this file in sync if anything changes.
