// AI Lab — one interactive panel per AI direction, all calling live backend models.
import { S, t, L, h, gel, pct, mult, api, toast, registerView, traceList, sparkline, fmtTime, fmtDateTime, now } from './core.js';
import * as NN from './neural.js';
import { ensureTrained, reload } from './views-main.js';

const $ = (sel, root = document) => root.querySelector(sel);
const TABS = [['search', 'Search (BFS / A*)'], ['knowledge', 'Knowledge base'], ['uncertainty', 'Uncertainty'], ['optimize', 'Optimization'], ['ml', 'Machine learning'], ['neural', 'Neural networks'], ['nlp', 'NLP assistant']];

registerView('ai', {
  title: () => t('AI Lab'),
  render(el) {
    const tab = S.ui.aiTab || 'search';
    el.innerHTML = `
      <div class="card flat" style="padding:14px 18px">
        <div class="row wrap between"><div><h2>${h(t('Seven AI components'))}</h2><div class="sub muted small">${h(t('Every component below runs real computation in this application — no static demo values.'))}</div></div>
          <div class="pill-list">${TABS.map(([id, label]) => `<button class="tab ${tab === id ? 'active' : ''}" data-aitab="${id}">${h(t(label))}</button>`).join('')}</div></div>
      </div>
      <div id="ai-body"><div class="card"><span class="spinner"></span> ${h(t('Loading…'))}</div></div>`;
    el.querySelectorAll('[data-aitab]').forEach(b => b.onclick = () => { S.ui.aiTab = b.dataset.aitab; renderView(); });
    const body = $('#ai-body', el);
    ({ search: tabSearch, knowledge: tabKnowledge, uncertainty: tabUncertainty, optimize: tabOptimize, ml: tabMl, neural: tabNeural, nlp: tabNlp })[tab](body);
  },
});
const renderView = () => document.dispatchEvent(new Event('sp:rerender'));

function routeSvg(route, spaces) {
  if (!route?.path?.length) return '';
  const W = 84, H = 46, X = (x) => 4 + x * 0.95, Y = (y) => H - 2 - y * 1.02;
  const path = route.path.map(p => `${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' ');
  const bays = spaces.map(s => `<rect x="${(X(s.x) - 1.4).toFixed(1)}" y="${(Y(s.y) - 1.4).toFixed(1)}" width="2.8" height="2.8" rx=".5" fill="${s.code === route.code ? 'var(--accent)' : s.status === 'OCCUPIED' ? 'var(--bad)' : s.status === 'RESERVED' ? 'var(--info)' : 'var(--ok)'}" opacity="${s.code === route.code ? 1 : .4}"/>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" style="max-height:240px"><rect width="${W}" height="${H}" fill="var(--panel-2)" rx="2"/>${bays}
    <polyline points="${path}" fill="none" stroke="var(--accent)" stroke-width="1.1" stroke-linejoin="round" stroke-dasharray="1.6 1"/>
    ${route.path.map((p, i) => `<circle cx="${X(p.x).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="${i === 0 ? 1.4 : 0.65}" fill="${i === 0 ? 'var(--ink)' : 'var(--accent)'}"/>`).join('')}</svg>`;
}

/* ============================================================== 1 SEARCH */
function tabSearch(el) {
  const code = S.ui.aiSpace || 'P12';
  el.innerHTML = `
    <div class="card">
      <div class="card-head"><div><h2>${h(t('Search (BFS / A*)'))}</h2><div class="sub">${h(t('Unweighted BFS expands the lot graph level by level to find the nearest feasible bay; A* uses Euclidean distance to the target as its heuristic for the route from the gate.'))}</div></div>
        <div class="row"><select class="input" id="s-space" style="max-width:140px">${S.data.spaces.map(s => `<option value="${s.code}" ${s.code === code ? 'selected' : ''}>${s.code}</option>`).join('')}</select>
        <button class="btn primary sm" id="s-run">${h(t('Run search'))}</button></div></div>
      <div id="s-out"><span class="spinner"></span></div>
    </div>`;
  const run = async () => {
    try {
      const r = await api(`/api/ai/search?space=${$('#s-space', el).value}`);
      S.ui.aiSpace = $('#s-space', el).value;
      $('#s-out', el).innerHTML = `
        <div class="grid g2">
          <div>${routeSvg({ ...r.astar, code: r.target }, S.data.spaces)}</div>
          <div>
            <div class="grid g3">
              <div class="kpi"><div class="lbl">A* ${h(t('Distance'))}</div><div class="val">${r.astar.distance} <small>m</small></div><div class="sub">${r.astar.expanded} ${h(t('Explored nodes'))}</div></div>
              <div class="kpi"><div class="lbl">BFS ${h(t('Explored nodes'))}</div><div class="val">${r.bfsExplored}</div><div class="sub">${h(t('Path'))}: ${r.bfs.distance} m</div></div>
              <div class="kpi accent"><div class="lbl">${h(t('Nearest available'))}</div><div class="val">${r.nearestAvailable ? r.nearestAvailable.code : '—'}</div><div class="sub">${r.nearestAvailable ? r.nearestAvailable.distance + ' m · BFS ' + r.bfsExplored : ''}</div></div>
            </div>
            <div class="table-wrap" style="margin-top:12px"><table><thead><tr><th>${h(t('Path'))}</th><th class="right">x, y</th></tr></thead>
              <tbody>${r.astar.path.map((p, i) => `<tr><td><span class="rank">${i}</span> <span class="mono">${h(p.id)}</span></td><td class="right mono small">${p.x}, ${p.y}</td></tr>`).join('')}</tbody></table></div>
            <div class="tiny muted" style="margin-top:8px">${h(t('Indicative layout — a physical site survey is required before deployment.'))}</div>
          </div>
        </div>`;
    } catch (e) { $('#s-out', el).innerHTML = `<div class="msg bad">${h(e.text || e.message)}</div>`; }
  };
  $('#s-run', el).onclick = run; run();
}

/* =========================================================== 2 KNOWLEDGE */
function tabKnowledge(el) {
  const data = S.data;
  el.innerHTML = `
    <div class="grid g-2-1">
      <div class="card">
        <div class="card-head"><h2>${h(t('Evaluate a case'))}</h2><span class="badge accent">RB-xx</span></div>
        <div class="grid g3">
          <div class="field"><label>${h(t('Goal'))}</label><select class="input" id="k-goal"><option value="reserve">${h(t('Reservation eligibility'))}</option><option value="entry">${h(t('Gate entry'))}</option></select></div>
          <div class="field"><label>${h(t('Vehicle'))}</label><select class="input" id="k-veh">${(data.myVehicles || []).map(v => `<option value="${v.id}">${h(v.plate)}</option>`).join('') || '<option>—</option>'}</select></div>
          <div class="field"><label>${h(t('Target bay'))}</label><select class="input" id="k-space">${data.spaces.map(s => `<option value="${s.code}">${s.code} (${s.kind}${s.vip ? ' VIP' : ''}${s.kind === 'EV' && !s.charging_ok ? ' fault' : ''})</option>`).join('')}</select></div>
          <div class="field" id="k-plate-wrap" style="display:none"><label>${h(t('Plate number'))}</label><input class="input mono" id="k-plate" placeholder="AA-123-BB"></div>
          <div class="field" id="k-conf-wrap" style="display:none"><label>${h(t('Recognition confidence'))}</label><input class="input" type="number" id="k-conf" min="0.3" max="0.999" step="0.01" value="0.97"></div>
        </div>
        <button class="btn primary" style="margin-top:10px" id="k-run">${h(t('Evaluate'))}</button>
        <div id="k-out" style="margin-top:12px"></div>
      </div>
      <div class="card">
        <div class="card-head"><h2>${h(t('Rules in the knowledge base'))}</h2><span class="badge">${S.ui.kbTotal || ''}</span></div>
        <div id="k-catalog" class="scroll-y" style="max-height:520px"><span class="spinner"></span></div>
      </div>
    </div>`;
  api('/api/ai/knowledge').then(r => {
    S.ui.kbTotal = r.totalRules;
    $('#k-catalog', el).innerHTML = r.catalog.map(g => `<div class="small muted" style="margin:8px 0 4px;text-transform:uppercase;letter-spacing:.06em">${h(g.goal)} (${g.rules.length})</div>
      ${g.rules.map(rule => `<div style="border-left:3px solid ${rule.effect === 'DENY' ? 'var(--bad)' : 'var(--warn)'};padding:6px 9px;margin-bottom:5px;background:var(--panel-2);border-radius:8px">
        <div><code><b>${h(rule.code)}</b></code> <span class="tiny muted">${h(rule.stage)} · ${h(rule.effect)}</span></div>
        <div class="tiny">${h(L(rule.msg))}</div><div class="tiny mono muted">${h(rule.condition)}</div></div>`).join('')}`).join('');
  }).catch(() => {});
  const sync = () => { const g = $('#k-goal', el).value; $('#k-plate-wrap', el).style.display = g === 'entry' ? '' : 'none'; $('#k-conf-wrap', el).style.display = g === 'entry' ? '' : 'none'; $('#k-veh', el).parentElement.style.display = g === 'entry' ? 'none' : ''; $('#k-space', el).parentElement.style.display = g === 'entry' ? 'none' : ''; };
  $('#k-goal', el).onchange = sync; sync();
  $('#k-run', el).onclick = async () => {
    const goal = $('#k-goal', el).value;
    const body = goal === 'entry'
      ? { goal, plate: $('#k-plate', el).value, confidence: Number($('#k-conf', el).value), method: 'ANPR' }
      : { goal, vehicleId: Number($('#k-veh', el).value), spaceCode: $('#k-space', el).value, from: now() + 10 * 60000, to: now() + 70 * 60000 };
    try {
      const r = await api('/api/ai/knowledge/evaluate', { method: 'POST', body });
      const cls = r.decision === 'ALLOW' ? 'ok' : r.decision === 'DENY' ? 'bad' : 'warn';
      $('#k-out', el).innerHTML = `<div class="msg ${cls}"><b>${h(r.decision)}</b>${r.rule ? ' · ' + h(r.rule) : ''} — ${h(L(r.message) || '')}${r.detail ? ` <span class="tiny muted">(${h(r.detail)})</span>` : ''}</div>
        <details open style="margin-top:8px"><summary class="small muted" style="cursor:pointer">${h(t('Rules checked'))} (${r.trace ? r.trace.length : 0})</summary>${traceList(r.trace)}</details>`;
    } catch (e) { $('#k-out', el).innerHTML = `<div class="msg bad">${h(e.text || e.message)}</div>`; }
  };
}

/* ========================================================= 3 UNCERTAINTY */
function tabUncertainty(el) {
  el.innerHTML = `
    <div class="grid g2">
      <div class="card">
        <div class="card-head"><h2>${h(t('Posterior P(plate correct)'))}</h2><span class="badge accent">Bayes</span></div>
        <p class="small muted">${h(t('Bayesian evidence combination decides whether automatic entry is safe, or whether a QR code / manual check is required.'))}</p>
        <div class="field"><label>${h(t('Plate confidence'))}: <b id="u-cv">0.92</b></label><input type="range" id="u-conf" min="0.3" max="0.995" step="0.005" value="0.92" style="width:100%"></div>
        <div class="row wrap" style="margin-top:8px">
          <label class="row small"><input type="checkbox" id="u-fmt" checked> ${h(t('Plate format valid'))}</label>
          <label class="row small"><input type="checkbox" id="u-match"> ${h(t('Matches a reservation'))}</label>
        </div>
        <div id="u-out" style="margin-top:12px"></div>
      </div>
      <div class="card">
        <div class="card-head"><h2>${h(t('No-show risk (naive Bayes)'))}</h2><span class="badge accent">naive Bayes</span></div>
        <div class="grid g2">
          <div class="field"><label>${h(t('Actor'))}</label><select class="input" id="u-cat"><option value="student">Student</option><option value="staff">Staff</option><option value="professor">Professor</option><option value="guest">Guest</option></select></div>
          <div class="field"><label>${h(t('Hours to lecture'))}</label><input class="input" type="number" step="0.25" id="u-htl" value="0.2"></div>
          <div class="field"><label>Past no-shows</label><input class="input" type="number" id="u-past" value="0"></div>
          <div class="field"><label>Booking lead time (h)</label><input class="input" type="number" id="u-lead" value="30"></div>
        </div>
        <div id="u-ns" style="margin-top:12px"></div>
      </div>
    </div>`;
  const run = async () => {
    try {
      const r = await api('/api/ai/uncertainty', { method: 'POST', body: { confidence: Number($('#u-conf', el).value), formatOk: $('#u-fmt', el).checked, matchesReservation: $('#u-match', el).checked, category: $('#u-cat', el).value, hoursToLecture: Number($('#u-htl', el).value), pastNoShows: Number($('#u-past', el).value), leadTimeH: Number($('#u-lead', el).value) } });
      const p = r.plate;
      const cls = p.decision === 'AUTO' ? 'ok' : p.decision === 'SECONDARY' ? 'warn' : 'bad';
      $('#u-out', el).innerHTML = `
        <div class="row between" style="align-items:flex-end"><div><div class="lbl small muted">${h(t('Posterior P(plate correct)'))}</div><div style="font-size:32px;font-weight:800">${pct(p.posterior * 100, 1)}</div></div>
          <span class="badge ${cls}">${h(p.decision)}</span></div>
        <div class="bar" style="margin:8px 0"><i style="width:${p.posterior * 100}%;background:${p.decision === 'AUTO' ? 'var(--ok)' : p.decision === 'SECONDARY' ? 'var(--warn)' : 'var(--bad)'}"></i></div>
        <div class="small">${h(L({ en: p.action, ka: p.action }))}</div>
        <div class="tiny muted">${h(t('ANPR auto threshold'))} ${p.autoThreshold} · ${h(t('ANPR secondary threshold'))} ${p.secondaryThreshold}</div>
        <div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>${h(t('Evidence'))}</th><th class="right">LR</th></tr></thead><tbody>${p.evidence.map(e => `<tr><td class="small mono">${h(e.name)}</td><td class="right">${e.lr}</td></tr>`).join('')}</tbody></table></div>`;
      const ns = r.noShow;
      $('#u-ns', el).innerHTML = `<div class="row between" style="align-items:flex-end"><div><div class="lbl small muted">P(no-show)</div><div style="font-size:32px;font-weight:800">${pct(ns.probability * 100, 1)}</div></div>
          <span class="badge">${h(t('Base rate'))} ${pct(ns.baseRate * 100, 1)}</span></div>
        <div class="bar" style="margin:8px 0"><i style="width:${ns.probability * 100}%;background:var(--warn)"></i></div>
        <div class="tiny muted">80% interval ${pct(ns.interval[0] * 100, 1)} – ${pct(ns.interval[1] * 100, 1)} · n=${ns.samples}</div>
        <div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>${h(t('Evidence'))}</th><th>value</th><th class="right">LR</th></tr></thead><tbody>${ns.contributions.map(c => `<tr><td class="small mono">${h(c.feature)}</td><td class="small">${h(c.value)}</td><td class="right">${c.likelihoodRatio}</td></tr>`).join('')}</tbody></table></div>`;
    } catch (e) { $('#u-out', el).innerHTML = `<div class="msg bad">${h(e.text || e.message)}</div>`; }
  };
  ['#u-conf', '#u-fmt', '#u-match', '#u-cat', '#u-htl', '#u-past', '#u-lead'].forEach(sel => { const n = $(sel, el); n.oninput = () => { if (sel === '#u-conf') $('#u-cv', el).textContent = Number(n.value).toFixed(2); }; n.onchange = run; });
  run();
}

/* ======================================================== 4 OPTIMIZATION */
function tabOptimize(el) {
  el.innerHTML = `
    <div class="card">
      <div class="card-head"><div><h2>${h(t('Optimization'))}</h2><div class="sub">${h(t('Hard restrictions (39 bays, EV/accessible eligibility, confirmed reservations) are enforced before the solver, so the objective can never override them.'))}</div></div>
        <div class="row"><input class="input" type="time" id="o-from" value="${new Date(now() + 3600000).toTimeString().slice(0, 5)}" style="max-width:120px"><input class="input" type="time" id="o-to" value="${new Date(now() + 3 * 3600000).toTimeString().slice(0, 5)}" style="max-width:120px"><button class="btn primary sm" id="o-run">${h(t('Run optimization'))}</button></div></div>
      <div id="o-out"><span class="spinner"></span></div>
    </div>`;
  const run = async () => {
    try {
      const d = new Date(now()); const mk = (s) => { const [hh, mm] = s.split(':').map(Number); const x = new Date(d); x.setHours(hh, mm, 0, 0); return x.getTime(); };
      const r = await api('/api/ai/optimize', { method: 'POST', body: { from: mk($('#o-from', el).value), to: mk($('#o-to', el).value) } });
      const bar = (v, color, label) => `<div class="stat-line"><span>${h(label)}</span><span class="row"><span class="bar" style="width:120px"><i style="width:${Math.max(0, Math.min(100, v * 100))}%;background:${color}"></i></span><b>${v.toFixed(2)}</b></span></div>`;
      const o = r.metrics.optimizer, b = r.metrics.baseline;
      const reqBy = Object.fromEntries(r.requests.map(q => [q.id, q]));
      el.querySelector('#o-out').innerHTML = `
        <div class="grid g4">
          <div class="kpi"><div class="lbl">${h(t('Requests'))}</div><div class="val">${r.requests.length}</div><div class="sub">${h(t('Free bays'))}: ${r.freeSpaces}</div></div>
          <div class="kpi ok"><div class="lbl">${h(t('Assigned'))}</div><div class="val">${r.assignment.length}</div><div class="sub">${h(t('Unassigned'))}: ${r.unassigned.length}</div></div>
          <div class="kpi accent"><div class="lbl">${h(t('Score'))}</div><div class="val">${o.score.toFixed(3)}</div><div class="sub">${h(t('Baseline (first-come greedy)'))}: ${b.score.toFixed(3)}</div></div>
          <div class="kpi"><div class="lbl">${h(t('Optimizer weights'))}</div><div class="val" style="font-size:15px">${r.weights.utilization}/${r.weights.fairness}/${r.weights.waiting}/${r.weights.conflicts}</div><div class="sub">${h(r.algorithm)}</div></div>
        </div>
        <div class="grid g2" style="margin-top:14px">
          <div class="card flat">
            <div class="card-head"><h3>${h(t('Optimizer (min-cost max-flow)'))}</h3><span class="badge accent">${h(t('Score'))} ${o.score.toFixed(3)}</span></div>
            ${bar(o.utilization, 'var(--ok)', t('Utilisation'))}${bar(o.fairness, 'var(--accent)', t('Fairness'))}${bar(o.waitingPenalty, 'var(--bad)', t('Waiting penalty'))}
          </div>
          <div class="card flat">
            <div class="card-head"><h3>${h(t('Baseline (first-come greedy)'))}</h3><span class="badge">${h(t('Score'))} ${b.score.toFixed(3)}</span></div>
            ${bar(b.utilization, 'var(--ok)', t('Utilisation'))}${bar(b.fairness, 'var(--accent)', t('Fairness'))}${bar(b.waitingPenalty, 'var(--bad)', t('Waiting penalty'))}
          </div>
        </div>
        <div class="table-wrap" style="margin-top:12px"><table><thead><tr><th>${h(t('Requests'))}</th><th>${h(t('Actor'))}</th><th class="right">waiting</th><th>${h(t('Assigned'))}</th><th>${h(t('Baseline (first-come greedy)'))}</th></tr></thead>
          <tbody>${r.requests.map(q => { const a = r.assignment.find(x => x.requestId === q.id); return `<tr><td class="mono">${h(q.id)}</td><td>${h(q.category)}</td><td class="right">${q.waitMin}m</td><td>${a ? `<span class="badge ok">${h(a.spaceCode)}</span>` : `<span class="badge warn">${h(t('Unassigned'))}</span>`}</td><td class="small muted">${h(r.metrics.baselineAssignment[q.id] || '—')}</td></tr>`; }).join('')}</tbody></table></div>`;
    } catch (e) { $('#o-out', el).innerHTML = `<div class="msg bad">${h(e.text || e.message)}</div>`; }
  };
  $('#o-run', el).onclick = run; run();
}

/* ================================================================== 5 ML */
function tabMl(el) {
  el.innerHTML = `<div class="card"><span class="spinner"></span> ${h(t('Loading…'))}</div>`;
  api('/api/ai/forecast').then(f => {
    const curve = f.curve.map(c => ({ label: c.label, pct: c.pct, band: c.band }));
    const m = f.metrics;
    el.innerHTML = `
      <div class="grid g4">
        <div class="kpi accent"><div class="lbl">${h(t('Forecast +30 min'))}</div><div class="val">${pct(f.pct30)}</div><div class="sub">${f.p30}/39 · ${h(t('Confidence'))} ${pct(f.bands.b30.confidence * 100)}</div></div>
        <div class="kpi accent"><div class="lbl">${h(t('Forecast +60 min'))}</div><div class="val">${pct(f.pct60)}</div><div class="sub">${f.p60}/39 · ${h(t('Confidence'))} ${pct(f.bands.b60.confidence * 100)}</div></div>
        <div class="kpi accent"><div class="lbl">${h(t('Forecast +120 min'))}</div><div class="val">${pct(f.pct120)}</div><div class="sub">${f.p120}/39 · ${h(t('Confidence'))} ${pct(f.bands.b120.confidence * 100)}</div></div>
        <div class="kpi"><div class="lbl">${h(t('Occupancy now'))}</div><div class="val">${pct(f.current.pct)}</div><div class="sub">${f.current.occupied}/39</div></div>
      </div>
      <div class="grid g-2-1" style="margin-top:16px">
        <div class="card">
          <div class="card-head"><h2>${h(t('Occupancy curve (next 12 h)'))}</h2><span class="badge">${h(t('Confidence'))} ${pct((f.bands.b60.confidence || 0) * 100)}</span></div>
          ${sparkline(curve, { label: p => p.label })}
          <div class="tiny muted">${h(t('Trained on 70 days of simulated history: gradient-boosted trees for occupancy and duration, logistic regression for no-shows.'))}</div>
        </div>
        <div class="col">
          <div class="card">
            <div class="card-head"><h2>${h(t('Expected departures'))}</h2></div>
            <div class="stat-line"><span>${h(t('next 30 min'))}</span><b>${f.departures.next30}</b></div>
            <div class="stat-line"><span>${h(t('next 60 min'))}</span><b>${f.departures.next60}</b></div>
            <div class="stat-line"><span>${h(t('Active sessions'))}</span><b>${f.departures.active}</b></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>${h(t('Model quality (held-out 25%)'))}</h2></div>
            <div class="stat-line"><span>${h(t('Occupancy'))} MAE</span><b>${m.occupancy.mae} / 39</b></div>
            <div class="stat-line"><span>${h(t('Occupancy'))} RMSE</span><b>${m.occupancy.rmse}</b></div>
            <div class="stat-line"><span>${h(t('Duration'))} MAE</span><b>${m.duration.mae} ${h(t('min'))}</b></div>
            <div class="stat-line"><span>${h(t('No-show rate'))} AUC</span><b>${m.noShow.auc}</b></div>
            <div class="stat-line"><span>${h(t('No-show rate'))} accuracy</span><b>${pct(m.noShow.accuracy * 100, 1)}</b></div>
            <div class="stat-line"><span>${h(t('Base rate'))}</span><b>${pct(m.noShow.baseRate * 100, 1)}</b></div>
            ${S.user.role === 'ADMIN' ? `<button class="btn sm" style="margin-top:8px" id="ml-retrain">${h(t('Retrain ML models'))}</button>` : ''}
          </div>
        </div>
      </div>
      <div class="card" style="margin-top:16px">
        <div class="card-head"><h2>${h(t('Expected duration by category'))}</h2></div>
        <div class="grid g4">${f.durations.map(d => `<div class="kpi"><div class="lbl">${h(d.category)}</div><div class="val">${d.expectedMin} <small>${h(t('min'))}</small></div></div>`).join('')}</div>
        <div class="tiny muted" style="margin-top:10px">${h(t('Lecture start times'))}: ${f.lectureTimes.join(' · ')} — ${f.event ? `event “${h(f.event.title)}” (${f.event.expectedVehicles} vehicles)` : 'no event today'}</div>
      </div>`;
    const btn = el.querySelector('#ml-retrain');
    if (btn) btn.onclick = async () => { try { const r = await api('/api/admin/retrain', { method: 'POST' }); toast(`AUC ${r.metrics.noShow.auc}`, 'ok'); renderView(); } catch (e) { toast(e.text, 'bad'); } };
  }).catch(e => { el.innerHTML = `<div class="msg bad">${h(e.text || e.message)}</div>`; });
}

/* ============================================================= 6 NEURAL */
function tabNeural(el) {
  const nn = S.nn || (S.nn = { mlp: null, accuracy: null });
  el.innerHTML = `
    <div class="grid g-1-2">
      <div class="card">
        <div class="card-head"><h2>${h(t('Neural networks'))}</h2>${nn.accuracy != null ? `<span class="badge ok">${h(t('Accuracy on held-out glyphs'))} ${pct(nn.accuracy * 100, 1)}</span>` : `<span class="badge warn">untrained</span>`}</div>
        <p class="small muted">${h(t('The MLP classifier (784 → 48 → 33) is initialised and trained in your browser on synthetic glyphs rendered on a canvas — no pre-trained weights are shipped.'))}</p>
        <div class="row wrap">
          <button class="btn sm primary" id="n-train">${h(t('Train model'))}</button>
          <label class="btn sm">${h(t('Upload a vehicle photo'))}<input type="file" accept="image/*" id="n-file" class="hidden"></label>
          <button class="btn sm" id="n-sample">${h(t('Use a generated sample'))}</button>
        </div>
        <div class="canvas-box" style="margin-top:10px"><canvas id="n-canvas" width="720" height="420" style="max-width:100%;height:auto"></canvas></div>
        <div class="row wrap" style="margin-top:10px"><button class="btn primary sm" id="n-read">${h(t('Read plate from photo'))}</button>
          <button class="btn sm" id="n-verify" disabled>${h(t('Check against reservations'))}</button></div>
        <div id="n-out" style="margin-top:10px"></div>
      </div>
      <div class="card">
        <div class="card-head"><h2>${h(t('Pipeline'))}</h2><span class="sub">784 → 48 → 33 MLP · softmax</span></div>
        <div class="small">${h(t('Pipeline: grayscale → adaptive threshold → connected components → line grouping → glyph normalisation → MLP → plate format.'))}</div>
        <div id="n-probs" style="margin-top:12px"></div>
        <div id="n-debug" class="tiny mono muted" style="margin-top:10px;white-space:pre-wrap"></div>
        <hr>
        <div id="n-verify-out"></div>
      </div>
    </div>`;
  const canvas = $('#n-canvas', el), out = $('#n-out', el), probsEl = $('#n-probs', el), dbg = $('#n-debug', el);
  const draw = (img) => { const ctx = canvas.getContext('2d'); ctx.clearRect(0, 0, canvas.width, canvas.height); const s = Math.min(canvas.width / (img.naturalWidth || img.width), canvas.height / (img.naturalHeight || img.height)); const w = (img.naturalWidth || img.width) * s, hh = (img.naturalHeight || img.height) * s; ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - hh) / 2, w, hh); };
  $('#n-train', el).onclick = async (e) => {
    const btn = e.currentTarget; btn.disabled = true; btn.innerHTML = `<span class="spinner"></span> ${h(t('Train model'))}…`;
    try { const r = await NN.trainModel(); S.nn = nn; nn.mlp = r.mlp; nn.accuracy = r.accuracy; nn.ms = r.ms; toast(`${t('Train model')} ✓ ${pct(r.accuracy * 100, 1)} · ${r.ms} ms`, 'ok'); renderView(); } catch (err) { toast(err.message, 'bad'); }
  };
  $('#n-sample', el).onclick = () => { const plates = (S.data.myVehicles || []).map(v => v.plate); NN.generatePlateSample(canvas, plates[Math.floor(Math.random() * Math.max(1, plates.length))] || 'AA-123-BB', 2 + Math.floor(Math.random() * 90)); S.ui.nnImage = null; out.innerHTML = `<span class="muted">${h(t('Use a generated sample'))}</span>`; };
  $('#n-file', el).onchange = (ev) => { const f = ev.target.files?.[0]; if (!f) return; const img = new Image(); img.onload = () => { draw(img); S.ui.nnImage = img; out.innerHTML = `<span class="muted">${h(f.name)}</span>`; }; img.src = URL.createObjectURL(f); };
  $('#n-read', el).onclick = async () => {
    try {
      const mlp = await ensureTrained(); nn.mlp = mlp; if (nn.accuracy == null) nn.accuracy = mlp.accuracy;
      const r = NN.recognizePlate(S.ui.nnImage || canvas, mlp);
      nn.last = r;
      if (!r.plate) { out.innerHTML = `<div class="msg warn">${h(r.reason || 'No plate found')}</div>`; dbg.textContent = JSON.stringify(r.debug); return; }
      out.innerHTML = `<div class="row wrap"><span class="badge accent">${h(t('Recognised plate'))}: <b class="mono">${h(r.plate)}</b></span>
        <span class="badge ${r.confidence >= 0.95 ? 'ok' : r.confidence >= 0.8 ? 'warn' : 'bad'}">${h(t('Recognition confidence'))} ${pct(r.confidence * 100, 1)}</span></div>`;
      probsEl.innerHTML = `<div class="small muted" style="margin-bottom:6px">${h(t('Character confidences'))}</div><div class="pill-list">${r.glyphs.map(g => `<span class="badge" title="${g.probs.map(p => p.ch + ' ' + p.p).join(', ')}">${h(g.ch)} <span class="muted">${Math.round(g.confidence * 100)}%</span></span>`).join('')}</div>`;
      dbg.textContent = JSON.stringify({ ...r.debug, glyphs: r.glyphs.length }, null, 1);
      $('#n-verify', el).disabled = false;
    } catch (err) { toast(err.message, 'bad'); }
  };
  $('#n-verify', el).onclick = async () => {
    const r = nn.last; if (!r?.plate) return;
    try {
      const res = await api('/api/ai/knowledge/evaluate', { method: 'POST', body: { goal: 'entry', plate: r.plate, confidence: r.confidence, method: 'ANPR' } });
      const cls = res.decision === 'ALLOW' ? 'ok' : res.decision === 'DENY' ? 'bad' : 'warn';
      $('#n-verify-out', el).innerHTML = `<div class="small muted" style="margin-bottom:6px">${h(t('Check against reservations'))} · ${h(t('Gate entry'))}</div><div class="msg ${cls}"><b>${h(res.decision)}</b>${res.rule ? ' · ' + h(res.rule) : ''} — ${h(L(res.message) || '')}</div>${traceList(res.trace)}`;
    } catch (err) { toast(err.text || err.message, 'bad'); }
  };
}

/* ================================================================ 7 NLP */
const EXAMPLES = [
  'Reserve an EV space today from 13:00 until 16:00',
  'How many spaces are free right now?',
  'How much will parking cost for 2 hours?',
  'Extend my parking by 1 hour',
  'Why was my entry rejected?',
  'Which event is causing increased demand?',
  'დამიჯავშნე ელექტრო ადგილი დღეს 13:00-დან 16:00-მდე',
  'რამდენი ადგილია თავისუფალი?',
  'გააგრძელე ჩემი ჯავშანი 1 საათით',
];
function tabNlp(el) {
  const hist = S.ui.nlpLog || (S.ui.nlpLog = []);
  el.innerHTML = `
    <div class="grid g-2-1">
      <div class="card">
        <div class="card-head"><h2>${h(t('NLP assistant'))}</h2><span class="badge accent">${h(t('Intent'))} + ${h(t('Slots'))}</span></div>
        <p class="small muted">${h(t('The assistant extracts intent and slots, then calls the same reservation service — it never writes to the database or opens the gate directly.'))}</p>
        <div class="chat" id="nlp-chat">${hist.map(m => m.who === 'me' ? `<div class="bubble me">${h(m.text)}</div>` : `<div class="bubble ai">${h(m.text)}</div>`).join('') || `<div class="small muted">${h(t('Try:'))}</div>`}</div>
        <div class="pill-list" style="margin-top:10px">${EXAMPLES.slice(0, 5).map(x => `<button class="btn xs" data-ex="${h(x)}">${h(x.slice(0, 34))}…</button>`).join('')}</div>
        <div class="pill-list" style="margin-top:6px">${EXAMPLES.slice(5).map(x => `<button class="btn xs" data-ex="${h(x)}">${h(x.slice(0, 30))}…</button>`).join('')}</div>
        <div class="row" style="margin-top:10px"><input class="input" id="nlp-in" placeholder="${h(t('Ask'))}…"><button class="btn primary" id="nlp-send">${h(t('Send'))}</button></div>
      </div>
      <div class="card">
        <div class="card-head"><h2>${h(t('Parsed request'))}</h2><span class="badge" id="nlp-conf">—</span></div>
        <div id="nlp-parse" class="small muted">—</div>
      </div>
    </div>`;
  const chat = $('#nlp-chat', el), parseEl = $('#nlp-parse', el);
  const send = async (text) => {
    if (!text?.trim()) return;
    hist.push({ who: 'me', text: text.trim() });
    chat.innerHTML += `<div class="bubble me">${h(text.trim())}</div>`;
    try {
      const r = await api('/api/ai/nlp', { method: 'POST', body: { text } });
      hist.push({ who: 'ai', text: L(r.reply) });
      chat.innerHTML += `<div class="bubble ai">${h(L(r.reply))}</div>`;
      $('#nlp-conf', el).textContent = `intent ${r.parse.intent} · ${pct(r.parse.confidence * 100, 0)}`;
      const slots = Object.entries(r.parse.slots).map(([k, v]) => `<tr><td class="mono">${h(k)}</td><td class="mono">${h(k === 'from' || k === 'to' ? fmtDateTime(v) : v)}</td></tr>`).join('');
      parseEl.innerHTML = `
        <div class="msg info" style="margin-bottom:8px"><b>intent</b>: ${h(r.parse.intent)} · <b>lang</b>: ${h(r.parse.lang)} · <b>${h(t('Confidence'))}</b>: ${pct(r.parse.confidence * 100, 0)}</div>
        <div class="table-wrap"><table><tbody>${slots || `<tr><td class="muted">—</td></tr>`}</tbody></table></div>
        <div class="tiny muted" style="margin-top:8px">${h(t('Action taken'))}:</div>
        <pre class="tiny mono" style="white-space:pre-wrap;max-height:180px;overflow:auto;background:var(--panel-2);padding:8px;border-radius:8px">${h(JSON.stringify(r.action, null, 1).slice(0, 1400))}</pre>`;
      chat.scrollTop = chat.scrollHeight;
    } catch (e) { toast(e.text || e.message, 'bad'); }
  };
  $('#nlp-send', el).onclick = () => { const v = $('#nlp-in', el).value; $('#nlp-in', el).value = ''; send(v); };
  $('#nlp-in', el).onkeydown = (e) => { if (e.key === 'Enter') { const v = e.target.value; e.target.value = ''; send(v); } };
  el.querySelectorAll('[data-ex]').forEach(b => b.onclick = () => send(b.dataset.ex));
}
