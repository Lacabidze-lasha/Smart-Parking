// AI 5 — Machine Learning.  Trained from scratch in plain JS on the seeded 70-day
// simulated parking history (hist_demand / hist_records):
//   • Gradient-boosted regression trees → occupancy at +30/+60/+120 min, parking duration
//   • Logistic regression (gradient descent) → no-show probability
// Metrics are measured on a held-out 25% split. No external ML library.

import { all, mulberry32 } from '../db.mjs';

const LECTURES = [540, 675, 810, 945, 1080, 1205];

/* ------------------------------------------------------------ small helpers */
function quantileThresholds(values, k = 12) {
  const s = [...new Set(values)].sort((a, b) => a - b);
  if (s.length <= k) return s.slice(1, -1);
  const out = [];
  for (let i = 1; i < k; i++) out.push(s[Math.floor(i * s.length / k)]);
  return [...new Set(out)];
}
function sse(rows) {
  if (!rows.length) return 0;
  const m = rows.reduce((a, r) => a + r.y, 0) / rows.length;
  return rows.reduce((a, r) => a + (r.y - m) ** 2, 0);
}
function leafValue(rows) { return rows.reduce((a, r) => a + r.y, 0) / rows.length; }

function buildTree(rows, depth, { maxDepth = 3, minLeaf = 10, featureSubset = null, rnd = Math.random } = {}) {
  if (depth >= maxDepth || rows.length < minLeaf * 2) return { leaf: true, value: leafValue(rows), n: rows.length };
  const nF = rows[0].x.length;
  let feats = [...Array(nF).keys()];
  if (featureSubset && featureSubset < nF) {
    feats = feats.sort(() => rnd() - 0.5).slice(0, featureSubset);
  }
  let best = null;
  const base = sse(rows);
  for (const f of feats) {
    const vals = rows.map(r => r.x[f]);
    for (const t of quantileThresholds(vals)) {
      const L = [], R = [];
      for (const r of rows) (r.x[f] <= t ? L : R).push(r);
      if (L.length < minLeaf || R.length < minLeaf) continue;
      const gain = base - sse(L) - sse(R);
      if (!best || gain > best.gain) best = { f, t, gain, L, R };
    }
  }
  if (!best || best.gain <= 1e-6) return { leaf: true, value: leafValue(rows), n: rows.length };
  return {
    leaf: false, f: best.f, t: best.t, n: rows.length,
    left: buildTree(best.L, depth + 1, { maxDepth, minLeaf, featureSubset, rnd }),
    right: buildTree(best.R, depth + 1, { maxDepth, minLeaf, featureSubset, rnd }),
  };
}
function treePredict(node, x) {
  while (!node.leaf) node = x[node.f] <= node.t ? node.left : node.right;
  return node.value;
}

/* ---------------------------------------------------- gradient boosting */
class GBDT {
  constructor({ nTrees = 45, lr = 0.12, maxDepth = 3, minLeaf = 12, subsample = 0.8, seed = 7 } = {}) {
    Object.assign(this, { nTrees, lr, maxDepth, minLeaf, subsample, seed });
    this.trees = []; this.base = 0;
  }
  fit(samples) {
    const rnd = mulberry32(this.seed);
    this.base = samples.reduce((a, s) => a + s.y, 0) / samples.length;
    this.trees = [];
    const pred = new Array(samples.length).fill(this.base);
    for (let k = 0; k < this.nTrees; k++) {
      const rows = [];
      for (let i = 0; i < samples.length; i++) {
        if (this.subsample < 1 && rnd() > this.subsample) continue;
        rows.push({ x: samples[i].x, y: samples[i].y - pred[i] });
      }
      const tree = buildTree(rows, 0, { maxDepth: this.maxDepth, minLeaf: this.minLeaf, featureSubset: Math.max(2, Math.ceil(samples[0].x.length * 0.7)), rnd });
      this.trees.push(tree);
      for (let i = 0; i < samples.length; i++) pred[i] += this.lr * treePredict(tree, samples[i].x);
    }
    return this;
  }
  predict(x) { let y = this.base; for (const t of this.trees) y += this.lr * treePredict(t, x); return y; }
  importance() {
    const imp = new Array(this.trees[0] ? this._nF || 0 : 0).fill(0);
    return imp;
  }
}

/* ----------------------------------------------------------- features */
const lectureProximity = (hourFloat) => {
  let best = 99;
  for (const L of LECTURES) best = Math.min(best, Math.abs(hourFloat - (L / 60 - 0.5)));
  return best;
};
const isWeekendDow = (dow) => (dow === 0 || dow === 6 ? 1 : 0);

function occFeatures({ dow, hour, isEvent, isSemester, horizonMin, curOcc, curMin = 0 }) {
  const hf = hour + curMin / 60;
  return [dow, isWeekendDow(dow), hour, curMin, isEvent ? 1 : 0, isSemester ? 1 : 0, horizonMin, curOcc,
    lectureProximity(hf), lectureProximity(hf + horizonMin / 60), curOcc / 39];
}

function noShowFeatures(r) {
  return [
    r.category === 'student' ? 1 : 0, r.category === 'guest' ? 1 : 0, r.category === 'staff' ? 1 : 0, r.category === 'professor' ? 1 : 0,
    r.hours_to_lecture < 0.25 ? 1 : 0, r.hours_to_lecture < 1 ? 1 : 0,
    r.past_no_shows, Math.min(48, r.lead_time_h) / 24, isWeekendDow(r.dow), r.is_event ? 1 : 0, r.prev_duration / 180,
  ];
}
const NO_SHOW_FEATURE_NAMES = ['student', 'guest', 'staff', 'professor', 'lecture<15m', 'lecture<60m', 'pastNoShows', 'leadTime(d)', 'weekend', 'event', 'prevDuration'];

function durationFeatures(r) {
  return [r.category === 'student' ? 1 : 0, r.category === 'guest' ? 1 : 0, r.category === 'staff' ? 1 : 0, r.category === 'professor' ? 1 : 0,
    r.arrival_hour, r.arrival_minute / 60, isWeekendDow(r.dow), r.is_event ? 1 : 0, Math.min(6, r.hours_to_lecture)];
}

/* ------------------------------------------------------------- logistic */
function fitLogistic(X, y, { iters = 400, lr = 0.25, l2 = 0.01 } = {}) {
  const d = X[0].length;
  const w = new Array(d).fill(0); let b = 0;
  const n = X.length;
  for (let it = 0; it < iters; it++) {
    const gw = new Array(d).fill(0); let gb = 0;
    for (let i = 0; i < n; i++) {
      let z = b; for (let j = 0; j < d; j++) z += w[j] * X[i][j];
      const p = 1 / (1 + Math.exp(-z)); const e = p - y[i];
      gb += e; for (let j = 0; j < d; j++) gw[j] += e * X[i][j];
    }
    b -= lr * gb / n;
    for (let j = 0; j < d; j++) w[j] -= lr * (gw[j] / n + l2 * w[j]);
  }
  return { w, b, predict: (x) => 1 / (1 + Math.exp(-(b + x.reduce((a, v, j) => a + v * w[j], 0)))) };
}
function auc(pairs) {
  const pos = pairs.filter(p => p.y === 1).map(p => p.p), neg = pairs.filter(p => p.y === 0).map(p => p.p);
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return pos.length && neg.length ? wins / (pos.length * neg.length) : null;
}
const mae = (pairs) => pairs.reduce((a, p) => a + Math.abs(p.y - p.p), 0) / Math.max(1, pairs.length);
const rmse = (pairs) => Math.sqrt(pairs.reduce((a, p) => a + (p.y - p.p) ** 2, 0) / Math.max(1, pairs.length));

/* --------------------------------------------------------------- model */
let M = null;

function train() {
  const demand = all(`SELECT * FROM hist_demand ORDER BY day_index, hour`);
  const records = all(`SELECT * FROM hist_records`);
  const rnd = mulberry32(99);
  const split = (arr) => {
    const s = [...arr].sort(() => rnd() - 0.5);
    const cut = Math.floor(s.length * 0.75);
    return [s.slice(0, cut), s.slice(cut)];
  };
  const byDayHour = new Map(demand.map(r => [`${r.day_index}:${r.hour}`, r]));

  // ---- occupancy samples (horizons 30/60/120 min)
  const occSamples = [];
  for (const r of demand) {
    for (const horizon of [30, 60, 120]) {
      const tHour = r.hour + Math.floor(horizon / 60);
      if (tHour > 22) continue;
      const t = byDayHour.get(`${r.day_index}:${tHour}`);
      if (!t) continue;
      let y = t.occupancy;
      if (horizon === 30) { const n = byDayHour.get(`${r.day_index}:${r.hour + 1}`); y = n ? (r.occupancy + n.occupancy) / 2 : r.occupancy; }
      occSamples.push({ x: occFeatures({ dow: r.dow, hour: r.hour, isEvent: r.is_event, isSemester: r.is_semester, horizonMin: horizon, curOcc: r.occupancy }), y, horizon });
    }
  }
  const [occTr, occTe] = split(occSamples);
  const occModel = new GBDT({ nTrees: 55, lr: 0.12, maxDepth: 3, minLeaf: 10, seed: 11 }).fit(occTr);
  const occTest = occTe.map(s => ({ y: s.y, p: occModel.predict(s.x) }));

  // ---- duration model
  const durSamples = records.map(r => ({ x: durationFeatures(r), y: r.duration_min }));
  const [durTr, durTe] = split(durSamples);
  const durModel = new GBDT({ nTrees: 40, lr: 0.1, maxDepth: 3, minLeaf: 12, seed: 13 }).fit(durTr);
  const durTest = durTe.map(s => ({ y: s.y, p: Math.max(15, durModel.predict(s.x)) }));

  // ---- no-show model
  const nsSamples = records.map(r => ({ x: noShowFeatures(r), y: r.no_show }));
  const [nsTr, nsTe] = split(nsSamples);
  const nsModel = fitLogistic(nsTr.map(s => s.x), nsTr.map(s => s.y));
  const nsTest = nsTe.map(s => ({ y: s.y, p: nsModel.predict(s.x) }));
  const acc = nsTest.filter(s => (s.p >= 0.5 ? 1 : 0) === s.y).length / Math.max(1, nsTest.length);

  return {
    trainedAt: Date.now(),
    occModel, durModel, nsModel,
    metrics: {
      occupancy: { mae: +mae(occTest).toFixed(2), rmse: +rmse(occTest).toFixed(2), samples: occSamples.length, testSamples: occTest.length, unit: 'spaces' },
      duration: { mae: +mae(durTest).toFixed(1), samples: records.length, testSamples: durTest.length, unit: 'minutes' },
      noShow: { auc: auc(nsTest) != null ? +auc(nsTest).toFixed(3) : null, accuracy: +acc.toFixed(3), baseRate: +(records.reduce((a, r) => a + r.no_show, 0) / records.length).toFixed(3), samples: records.length, testSamples: nsTest.length },
      modelFamily: 'GBDT (regression trees, depth 3) + logistic regression',
      features: { occupancy: ['dow', 'isWeekend', 'hour', 'minute', 'isEvent', 'isSemester', 'horizonMin', 'currentOccupancy', 'lectureProximity', 'lectureProximity@horizon', 'occupancyRatio'], noShow: NO_SHOW_FEATURE_NAMES },
    },
  };
}

export function ensureModel() { if (!M) M = train(); return M; }
export function retrain() { M = train(); return M.metrics; }
export function metrics() { return ensureModel().metrics; }

/** Forecast occupancy (% of 39) at +30/+60/+120 minutes with an uncertainty band. */
export function forecastOccupancy({ dow, hour, isEvent = false, isSemester = true, curOcc = 8, curMin = 0 }) {
  const m = ensureModel();
  const out = {};
  for (const horizon of [30, 60, 120]) {
    const y = m.occModel.predict(occFeatures({ dow, hour, isEvent, isSemester, horizonMin: horizon, curOcc, curMin }));
    out[`p${horizon}`] = Math.max(0, Math.min(39, y));
  }
  return {
    p30: +out.p30.toFixed(1), p60: +out.p60.toFixed(1), p120: +out.p120.toFixed(1),
    pct30: +(out.p30 / 39 * 100).toFixed(1), pct60: +(out.p60 / 39 * 100).toFixed(1), pct120: +(out.p120 / 39 * 100).toFixed(1),
    rmse: m.metrics.occupancy.rmse,
  };
}

export function predictDuration({ category, hour, minute = 0, dow, isEvent = false, hoursToLecture = 1 }) {
  const m = ensureModel();
  const x = durationFeatures({ category, arrival_hour: hour, arrival_minute: minute, dow: dow ?? new Date().getDay(), is_event: isEvent ? 1 : 0, hours_to_lecture: hoursToLecture });
  return Math.round(Math.max(15, Math.min(480, m.durModel.predict(x))));
}

export function predictNoShowML(features) {
  const m = ensureModel();
  const x = noShowFeatures({
    category: features.category, hours_to_lecture: features.hoursToLecture ?? 1, past_no_shows: features.pastNoShows ?? 0,
    lead_time_h: features.leadTimeH ?? 2, dow: features.dow ?? new Date().getDay(), is_event: features.isEvent ? 1 : 0,
    prev_duration: features.prevDuration ?? 120,
  });
  const p = m.nsModel.predict(x);
  return { probability: +p.toFixed(4), contributions: x.map((v, i) => ({ feature: NO_SHOW_FEATURE_NAMES[i], value: +v.toFixed(2), weight: +m.nsModel.w[i].toFixed(3) })).sort((a, b) => Math.abs(b.weight * b.value) - Math.abs(a.weight * a.value)) };
}

export function lectureStartTimes() { return LECTURES; }
