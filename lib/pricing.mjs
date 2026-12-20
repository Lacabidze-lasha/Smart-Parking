// Dynamic pricing engine. All money is integer tetri; every calculation is exact
// rational arithmetic (BigInt) rounded half-up, then capped at the configured ceiling.
import { all, get, configNum } from './db.mjs';

export function tariffConfig() {
  return {
    rates: Object.fromEntries(all(`SELECT category,hourly_rate_tetri,label,active FROM tariffs`).map(r => [r.category, r])),
    periods: all(`SELECT * FROM tariff_periods WHERE active=1 ORDER BY start_min`),
    bands: all(`SELECT * FROM demand_bands ORDER BY min_pct`),
    evRate: configNum('ev_charge_tetri_per_hour', 50),
    cap: configNum('max_price_tetri', 800),
  };
}

const minuteOfDay = (ts) => { const d = new Date(ts); return d.getHours() * 60 + d.getMinutes(); };

function periodAt(min, periods) {
  // periods may wrap midnight (start > end)
  for (const p of periods) {
    if (p.start_min <= p.end_min) { if (min >= p.start_min && min < p.end_min) return p; }
    else if (min >= p.start_min || min < p.end_min) return p;
  }
  return periods[0];
}

/** Split [from,to] into per-period minute segments. Pure timeline walk, no arrival-hour shortcut. */
export function splitByPeriod(from, to, periods) {
  const out = [];
  let cur = from;
  let guard = 0;
  while (cur < to && guard++ < 2000) {
    const d = new Date(cur);
    const mod = d.getHours() * 60 + d.getMinutes();
    const p = periodAt(mod, periods);
    // next boundary = the minute at which this period stops applying
    const endMin = p.end_min <= p.start_min && mod >= p.start_min ? p.end_min + 1440 : p.end_min;
    const next = new Date(cur);
    next.setHours(0, endMin, 0, 0);
    if (next.getTime() <= cur) next.setTime(cur + 60_000);
    const segEnd = Math.min(to, next.getTime());
    const minutes = (segEnd - cur) / 60_000;
    const last = out[out.length - 1];
    if (last && last.periodId === p.id) last.minutes += minutes;
    else out.push({ periodId: p.id, name: p.name, minutes, multiplierBp: p.multiplier_bp });
    cur = segEnd;
  }
  return out;
}

export function bandFor(pct, bands) {
  for (const b of bands) if (pct >= b.min_pct && pct <= b.max_pct) return b;
  return bands[bands.length - 1];
}

const roundHalfUp = (num, den) => (2n * num + den) / (2n * den);
const DEN = 6_000_000_000n; // 60 * 10000 * 10000

/**
 * Compute a quote.
 * @param {{category:string, from:number, to:number, evMinutes?:number, occupancyPct:number}} input
 * @param {object} [snapshot] locked tariff configuration (rates/periods/bands/cap/evRate) + demand multiplier
 */
export function quote(input, snapshot = null) {
  const cfg = snapshot?.tariff ?? tariffConfig();
  const rate = cfg.rates[input.category];
  if (!rate) throw new Error(`NO_TARIFF:${input.category}`);
  const rateTetri = rate.hourly_rate_tetri;
  const demandBp = snapshot?.demandMultiplierBp ?? bandFor(input.occupancyPct, cfg.bands).multiplier_bp;
  const bandLabel = snapshot?.bandLabel ?? bandFor(input.occupancyPct, cfg.bands).label;
  const segs = splitByPeriod(input.from, input.to, cfg.periods).map(s => ({
    ...s,
    tetri: Number(roundHalfUp(BigInt(Math.round(s.minutes * 100)) * BigInt(rateTetri) * BigInt(s.multiplierBp) * BigInt(demandBp),
      DEN * 100n)) / 1,
  }));
  const parkingNum = segs.reduce((a, s) => a + BigInt(Math.round(s.minutes * 100)) * BigInt(rateTetri) * BigInt(s.multiplierBp) * BigInt(demandBp), 0n);
  const evMin = Math.max(0, Math.round((input.evMinutes || 0) * 100));
  const evNum = BigInt(evMin) * BigInt(cfg.evRate) * 100_000_000n;
  const rawTetri = Number(roundHalfUp(parkingNum + evNum, DEN * 100n));
  const evCostTetri = cfg.evRate ? Number(roundHalfUp(evNum, DEN * 100n)) : 0;
  const total = Math.min(cfg.cap, rawTetri);
  return {
    category: input.category,
    minutes: Math.round((input.to - input.from) / 60_000),
    rateTetriPerHour: rateTetri,
    demandMultiplierBp: demandBp,
    bandLabel,
    demandSource: snapshot?.demandSource ?? 'forecast',
    lines: segs,
    parkingTetri: rawTetri - evCostTetri,
    evCostTetri,
    rawTotalTetri: rawTetri,
    capTetri: cfg.cap,
    capApplied: rawTetri > cfg.cap,
    totalTetri: total,
    totalGel: (total / 100).toFixed(2),
    computedAt: Date.now(),
  };
}

export function snapshotFor(category, occupancyPct, from, to) {
  const cfg = tariffConfig();
  const band = bandFor(occupancyPct, cfg.bands);
  return {
    tariff: cfg,
    demandMultiplierBp: band.multiplier_bp,
    bandLabel: band.label,
    demandSource: 'forecast',
    lockedAt: Date.now(),
    category, from, to,
  };
}

export { minuteOfDay };
