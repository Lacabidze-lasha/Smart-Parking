// AI 7 — NLP.  Deterministic bilingual (Georgian / English) intent + slot extraction.
// The parser only produces a structured draft; the assistant handler passes it to the
// same reservation/extension/cancel services, which run the normal KB validation.

const KA = /[\u10A0-\u10FF]/;

const INTENTS = {
  create_reservation: [['reserve', 3], ['book', 3], ['parking', 1], ['need a spot', 2], ['დაჯავშნ', 2], ['მიჯავშნ', 3], ['ჯავშნ', 1], ['რეზერვ', 3], ['მინდა ადგილი', 3], ['ადგილი მჭირდება', 3]],
  cancel: [['cancel', 3], ['გააუქმ', 3], ['გაუქმება', 2], ['მოაშორე ჯავშანი', 3]],
  extend: [['extend', 3], ['more time', 2], ['გააგრძელ', 3], ['გაგრძელება', 2], ['მეტი დრო', 2]],
  availability: [['available', 2], ['free space', 2], ['how many', 2], ['თავისუფალ', 2], ['რამდენი ადგილ', 3], ['ადგილებია', 2], ['ადგილია', 1]],
  price: [['price', 3], ['cost', 2], ['how much', 2], ['ფასი', 3], ['რამდენი ღირს', 3], ['ღირს', 2], ['ტარიფ', 2]],
  explain: [['why', 2], ['rejected', 2], ['declined', 2], ['რატომ', 2], ['უარყო', 3], ['უარყოფილ', 2], ['არ მიღეს', 2]],
  event: [['event', 2], ['conference', 3], ['demand', 2], ['ივენთ', 3], ['კონფერენც', 3], ['ღონისძიებ', 3]],
  help: [['help', 3], ['what can you do', 3], ['დახმარებ', 3], ['შეგიძლია', 1]],
};

function normText(s) {
  return String(s || '').toLowerCase().replace(/[!?;()"',]/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseTimes(text) {
  const out = [];
  let m;
  const re = /(\d{1,2})\s*[:.]\s*(?:(\d{2}))?/g;
  while ((m = re.exec(text))) out.push({ h: Number(m[1]), m: Number(m[2] || 0), idx: m.index, raw: m[0] });
  const re2 = /(\d{1,2})\s*(?:საათ(?:ზე|ზედ|იდან)?|am|pm|h\b)/g;
  while ((m = re2.exec(text))) {
    let h = Number(m[1]);
    if (/pm/.test(m[0]) && h < 12) h += 12;
    if (!out.some(t => Math.abs(t.idx - m.index) < 6 && t.h === h)) out.push({ h, m: 0, idx: m.index, raw: m[0] });
  }
  return out.sort((a, b) => a.idx - b.idx);
}

function parseDuration(text) {
  let m = text.match(/(\d+(?:[.,]\d+)?)\s*(?:საათ|hour|hr|h\b)/);
  if (m) return Math.round(parseFloat(m[1].replace(',', '.')) * 60);
  m = text.match(/(\d+)\s*(?:წუთ|min)/);
  if (m) return Number(m[1]);
  return null;
}

/** Extract intent + slots from a bilingual sentence. */
export function parse(text, refNow = Date.now()) {
  const raw = String(text || '').trim();
  const t = normText(raw);
  const lang = KA.test(raw) ? 'ka' : 'en';
  const scores = {};
  const matched = [];
  for (const [intent, kws] of Object.entries(INTENTS)) {
    let s = 0;
    for (const [kw, w] of kws) if (t.includes(kw)) { s += w; matched.push({ intent, keyword: kw, weight: w }); }
    if (s) scores[intent] = s;
  }
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  let intent = ranked[0]?.[0] || 'unknown';
  // "reserve" + explicit disjoint times → create_reservation; "reserve" with extend words → extend
  if (intent === 'create_reservation' && scores.extend && scores.extend >= scores.create_reservation) intent = 'extend';
  // a lone "1 საათი" in an extension request is a duration, not a clock time
  if (intent === 'extend' && parseTimes(t).length === 1 && parseDuration(t)) times.length = 0;

  const slots = {};
  const entities = [];
  const times = parseTimes(t);
  const durationMin = parseDuration(t);
  const tomorrow = /ხვალ|tomorrow/.test(t);
  if (times.length) {
    const base = new Date(refNow);
    if (tomorrow) base.setDate(base.getDate() + 1);
    const mk = (h, mi) => { const d = new Date(base); d.setHours(h, mi, 0, 0); return d.getTime(); };
    slots.from = mk(times[0].h, times[0].m);
    if (times.length > 1) slots.to = mk(times[1].h, times[1].m);
    else if (durationMin) slots.durationMin = durationMin;
    entities.push({ type: 'time', value: times.map(x => x.raw) });
  } else if (durationMin) { slots.durationMin = durationMin; entities.push({ type: 'duration', value: durationMin }); }

  if (/ელექტრ|electric|\bev\b|დამტენ|charg/.test(t)) { slots.vehicleType = 'electric'; entities.push({ type: 'vehicleType', value: 'electric' }); }
  if (/ადაპტირებ|შშმ|accessible|disabled|wheelchair/.test(t)) { slots.accessible = true; entities.push({ type: 'accessible', value: true }); }
  if (/\bvip\b|ვიპ/.test(t)) { slots.vip = true; entities.push({ type: 'vip', value: true }); }
  const plate = raw.toUpperCase().match(/\b([A-Z]{2})\s?-?\s?(\d{3})\s?-?\s?([A-Z]{2})\b/);
  if (plate) { slots.plate = `${plate[1]}-${plate[2]}-${plate[3]}`; entities.push({ type: 'plate', value: slots.plate }); }
  const sp = raw.toUpperCase().match(/\b(P\d{1,2}|EV0?\d|ACC0?\d)\b/);
  if (sp) { slots.spaceCode = sp[1]; entities.push({ type: 'space', value: sp[1] }); }

  // intent-weighted confidence
  const top = ranked[0]?.[1] || 0;
  const second = ranked[1]?.[1] || 0;
  let confidence = intent === 'unknown' ? 0.15 : Math.min(0.95, 0.45 + 0.1 * Math.min(5, top) - 0.05 * (second ? second / top : 0) + 0.04 * Object.keys(slots).length);
  return {
    raw, lang, intent, confidence: +confidence.toFixed(2),
    scores: Object.fromEntries(ranked), matched: matched.filter(m => m.intent === intent),
    slots, entities, normalized: t,
    parser: 'bilingual rule-based NLU (lexicon + regex slots)',
  };
}
