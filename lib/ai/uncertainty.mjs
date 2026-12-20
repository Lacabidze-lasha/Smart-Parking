// AI 3 — Uncertainty.  Bayesian evidence combination for:
//  (a) licence-plate recognition confidence → auto / secondary (QR) / manual decision
//  (b) reservation no-show probability (naive Bayes, likelihood ratios learned from history)
//  (c) demand forecast confidence intervals
import { all, get } from '../db.mjs';

const clamp = (p, lo, hi) => Math.min(hi, Math.max(lo, p));
const odds = (p) => p / (1 - p);
const sigmoid = (x) => 1 / (1 + Math.exp(-x));
const logit = (p) => Math.log(p / (1 - p));

/* ------------------------------------------------- (a) plate recognition */
export function platePosterior({ confidence, formatOk = true, matchesReservation = false, ocrAgreement = null, lang = 'en' }) {
  const c = clamp(Number(confidence) || 0, 0.01, 0.995);
  const evidence = [];
  let logOdds = logit(0.5);
  const add = (name, lr) => { logOdds += Math.log(lr); evidence.push({ name, lr: +lr.toFixed(3) }); };
  add('classifier_confidence', odds(c));                        // neural net softmax probability
  add('plate_format_valid', formatOk ? 1.6 : 0.2);              // AA-123-BB grammar
  if (ocrAgreement != null) add('two_pass_agreement', ocrAgreement ? 1.5 : 0.5);   // original vs deskewed pass
  add('matches_a_reservation', matchesReservation ? 3.0 : 0.3);
  const p = sigmoid(logOdds);
  let decision, action;
  if (p >= 0.95) { decision = 'AUTO'; action = lang === 'ka' ? 'ავტომატური გადამოწმება' : 'Automatic verification'; }
  else if (p >= 0.80) { decision = 'SECONDARY'; action = lang === 'ka' ? 'საჭიროა QR კოდით მეორეული დადასტურება' : 'QR code secondary verification required'; }
  else { decision = 'MANUAL'; action = lang === 'ka' ? 'საჭიროა დაცვის თანამშრომლის მექანიკური შემოწმება' : 'Manual verification by security required'; }
  return { posterior: +p.toFixed(4), prior: 0.5, evidence, decision, action, autoThreshold: 0.95, secondaryThreshold: 0.80 };
}

/* ------------------------------------------------------- (b) no-show model */
let nbTables = null;
function featurize(r) {
  return {
    category: r.category,
    leadTime: r.lead_time_h <= 6 ? '<=6h' : r.lead_time_h <= 24 ? '6-24h' : '>24h',
    hoursToLecture: r.hours_to_lecture < 0.25 ? '<15m' : r.hours_to_lecture < 1 ? '15-60m' : '>60m',
    pastNoShows: r.past_no_shows >= 2 ? '2+' : String(r.past_no_shows),
    weekend: (r.dow === 0 || r.dow === 6) ? 'yes' : 'no',
    event: r.is_event ? 'yes' : 'no',
  };
}
function trainNaiveBayes() {
  if (nbTables) return nbTables;
  const rows = all(`SELECT * FROM hist_records`);
  const base = rows.reduce((a, r) => a + r.no_show, 0) / rows.length;
  const feats = ['category', 'leadTime', 'hoursToLecture', 'pastNoShows', 'weekend', 'event'];
  const table = {};
  for (const f of feats) table[f] = {};
  for (const r of rows) {
    const fr = featurize(r);
    for (const f of feats) {
      const v = table[f][fr[f]] || (table[f][fr[f]] = { yes: 0, no: 0 });
      if (r.no_show) v.yes++; else v.no++;
    }
  }
  // likelihood ratios P(feature|no-show) / P(feature|shown), Laplace-smoothed
  const lr = {};
  for (const f of feats) {
    lr[f] = {};
    for (const [val, c] of Object.entries(table[f])) {
      const pYes = (c.yes + 0.5) / (rows.filter(r => r.no_show).length + 1);
      const pNo = (c.no + 0.5) / (rows.filter(r => !r.no_show).length + 1);
      lr[f][val] = pYes / pNo;
    }
  }
  nbTables = { base, lr, n: rows.length, feats };
  return nbTables;
}
export function noShowProbability(input) {
  const nb = trainNaiveBayes();
  const fr = featurize({ dow: input.dow ?? new Date().getDay(), is_event: input.isEvent ? 1 : 0, ...input });
  let lo = logit(clamp(nb.base, 0.001, 0.999));
  const contributions = [];
  for (const f of nb.feats) {
    const l = nb.lr[f]?.[fr[f]];
    if (l) { lo += Math.log(l); contributions.push({ feature: f, value: fr[f], likelihoodRatio: +l.toFixed(3) }); }
  }
  const p = sigmoid(lo);
  const se = Math.sqrt(p * (1 - p) / Math.max(30, nb.n));
  return { probability: +p.toFixed(4), baseRate: +nb.base.toFixed(4), contributions,
    interval: [+clamp(p - 1.28 * se, 0, 1).toFixed(4), +clamp(p + 1.28 * se, 0, 1).toFixed(4)], samples: nb.n };
}

/* ------------------------------------------- (c) forecast uncertainty band */
export function forecastBand(mean, rmse, z = 1.28) {
  const lo = Math.max(0, mean - z * rmse), hi = Math.min(39, mean + z * rmse);
  const width = hi - lo;
  const confidence = +(1 - Math.min(1, width / 39)).toFixed(3);
  return { low: +lo.toFixed(1), high: +hi.toFixed(1), rmse: +rmse.toFixed(2), confidence };
}
