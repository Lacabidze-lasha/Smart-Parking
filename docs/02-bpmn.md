# Business process models (BPMN 2.0)

Swimlanes: **User** · **System** (rules, AI, database) · **Gate / Security**.
Every gateway is exclusive (XOR). The same flows are rendered in the app under **Workflows**.

## A. Reservation, allocation and entry

```mermaid
flowchart TD
  subgraph U[User]
    A([Start: sign in]) --> B[Choose vehicle and interval]
    H[Confirm quoted price]
    W[Leave, arrive later]
  end
  subgraph S[System]
    C{Account / vehicle valid? RB-01..05}
    D{One active reservation? RB-06/07}
    E[BFS/A*: candidate compatible bays]
    F{Space type & charger ok? RB-08..12}
    G{Interval free? RB-15}
    I[Min-cost-flow score, assign bay]
    J[Quote: periods × rate × demand, cap 8 GEL]
    K[COMMIT reservation CONFIRMED + QR/token]
    L[Offer waiting-list position + alternates]
    M{ANPR confidence RB-26}
    N[Check RB-21..25: plate, window, match, bay]
    P[CONFIRMED → CHECKED_IN]
    Q[Session ACTIVE · bay OCCUPIED]
  end
  subgraph G[Gate / Security]
    V{Arrival window RB-23}
    X[QR verification]
    Y[Manual check]
    Z([DENY: gate stays closed])
  end
  A --> C
  C -- no --> Z
  C -- yes --> D
  D -- no --> Z
  D -- yes --> E --> F
  F -- incompatible --> L
  F -- ok --> G
  G -- conflict --> L
  G -- free --> I --> J --> H
  H --> K --> W
  W --> M
  M -- <0.80 --> Y --> X
  M -- 0.80-0.95 --> X
  M -- >=0.95 --> N
  X --> N
  N -- fail --> V
  V -- early/late --> Z
  V -- ok --> N
  N -- ok --> P --> Q
```

**Rules enforced at the gate** (`lib/kb.mjs`, goal `entry`):

| Code | Stage | Deny condition |
|---|---|---|
| RB-20 | Recognition | plate not in `AA-123-BB` grammar |
| RB-21 | Reservation | no CONFIRMED reservation for the plate |
| RB-22 | Reservation | status ≠ CONFIRMED |
| RB-23 | Time window | before `arrival − early_window` or after `arrival + grace` |
| RB-24 | Match | recognised plate ≠ vehicle plate on reservation |
| RB-25 | Space | bay out of service or already occupied → admin alert |
| RB-26 | Uncertainty | confidence < 0.95 → REQUIRE_SECONDARY (QR) / < 0.80 → REQUIRE_MANUAL |

## B. Parking session: extension, exit and payment

```mermaid
flowchart TD
  subgraph U[User]
    A([Active session]) --> B{Need more time?}
    B -- yes --> C[Request extension]
    E([Departure])
  end
  subgraph S[System]
    D{Conflict after current departure? RB-15}
    F{Forecast occupancy <= limit?}
    G[Re-quote extra interval at current tariff]
    H[Update departure + planned_departure · audit]
    I[Keep original departure]
    J[Camera reads plate at exit]
    K[Find ACTIVE session]
    L[Actual duration = exit - entry]
    M[Price: locked snapshot + extensions + overstay]
    N{Σ > 8.00 GEL?}
    O[Cap at 8.00]
    P{Payment simulated}
    Q[COMPLETED · bay released · waitlist offered]
    R[UNPAID balance recorded, bay still released]
  end
  subgraph G[Gate]
    T[Barrier opens, vehicle leaves]
  end
  B -- no --> E
  C --> D
  D -- conflict --> I
  D -- free --> F
  F -- demand too high --> I
  F -- ok --> G --> H
  E --> J --> K --> L --> M --> N
  N -- yes --> O --> P
  N -- no --> P
  P -- success --> Q --> T
  P -- fail --> R --> T
```

## Exception events (all implemented in code)

| Event | Trigger | Handling | Code |
|---|---|---|---|
| **Timer** | `arrival + grace` passed without entry | reservation → `NO_SHOW`, bay released, waitlist promoted | `housekeeping()` |
| **Cancellation** | user/admin cancels CONFIRMED/PENDING | status `CANCELLED`, bay released, waitlist promoted | `cancelReservation()` |
| **No-show** | same as timer | included in no-show rate + ML base rate | `housekeeping()` |
| **Error** | camera/gate unavailable, recognition uncertain | `REQUIRE_SECONDARY` / `REQUIRE_MANUAL`, QR or manual path | `RB-26` |
| **Manual verification** | security confirms a booking | `method: 'MANUAL'` entry, logged in `camera_events` | `gateEntry()` |
| **Maintenance** | bay or charger out of service | `base_status` / `charger_status`; excluded from offers (`RB-10`, `RB-11`) | admin spaces tab |
| **Overstay** | planned departure passed | flagged on session, extra time billed at current tariff | `closeSession()` |
| **Offer expiry** | waiting-list offer not accepted in time | offer `EXPIRED`, reservation `EXPIRED`, next in list offered | `housekeeping()` |
| **VIP release** | VIP deadline reached without a holder | `vip_until`, `vip_note` cleared, bay back to pool | `housekeeping()` |

## State machines

```
Reservation:  PENDING ──accept──▶ CONFIRMED ──entry──▶ CHECKED_IN ──exit──▶ COMPLETED
                 │                    │                  │
                 ├─expire/cancel──▶ EXPIRED/CANCELLED   └─ no-show (grace) ─▶ NO_SHOW
                 └───────────────────┴──────────────────────────────────────▶ REJECTED (never stored)

Session:      ACTIVE ──exit+paid──▶ CLOSED
                 └──────exit+failed──▶ CLOSED_UNPAID ──settle──▶ (payment PAID_SIMULATED)

Space (derived): OUT_OF_SERVICE > OCCUPIED (ACTIVE session) > RESERVED (CONFIRMED/CHECKED_IN now) > AVAILABLE
```
