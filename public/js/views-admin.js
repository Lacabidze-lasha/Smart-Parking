// Administrator dashboard, event management and the BPMN workflow reference view.
import { S, t, L, h, gel, pct, mult, api, refresh, toast, registerView, statusBadge, resBadge, lotMap, legend, fmtTime, fmtDate, fmtDateTime, fmtDur, relTime, now, sparkline } from './core.js';
import { reload } from './views-main.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

const ADMIN_TABS = [['monitoring', 'Monitoring & spaces'], ['security', 'Reservations & security'], ['pricing', 'Pricing'], ['settings', 'Settings'], ['analytics', 'Analytics'], ['audit', 'Audit log'], ['simulation', 'Simulation']];

registerView('admin', {
  title: () => t('Admin'),
  render(el) {
    if (S.user.role !== 'ADMIN') { el.innerHTML = `<div class="msg bad">${h(t('Administrator role required.'))}</div>`; return; }
    const tab = S.ui.adminTab || 'monitoring';
    el.innerHTML = `<div class="tabs">${ADMIN_TABS.map(([id, label]) => `<button class="tab ${tab === id ? 'active' : ''}" data-atab="${id}">${h(t(label))}</button>`).join('')}</div><div id="admin-body"></div>`;
    el.querySelectorAll('[data-atab]').forEach(b => b.onclick = () => { S.ui.adminTab = b.dataset.atab; renderView(); });
    const body = $('#admin-body', el);
    ({ monitoring: tabMonitoring, security: tabSecurity, pricing: tabPricing, settings: tabSettings, analytics: tabAnalytics, audit: tabAudit, simulation: tabSimulation })[tab]?.(body);
  },
});

const renderView = () => document.dispatchEvent(new Event('sp:rerender'));

/* ------------------------------------------------------------ monitoring */
function tabMonitoring(el) {
  const d = S.data;
  const VIP_DEFAULT = 60;
  el.innerHTML = `
    <div class="grid g4" style="margin-bottom:16px">
      <div class="kpi ok"><div class="lbl">${h(t('Available'))}</div><div class="val">${d.stats.available}</div></div>
      <div class="kpi bad"><div class="lbl">${h(t('Occupied'))}</div><div class="val">${d.stats.occupied}</div></div>
      <div class="kpi accent"><div class="lbl">${h(t('Reserved'))}</div><div class="val">${d.stats.reserved}</div></div>
      <div class="kpi warn"><div class="lbl">${h(t('Out of service'))}</div><div class="val">${d.stats.outOfService}</div><div class="sub">${h(t('VIP designated'))}: ${d.stats.vip}</div></div>
    </div>
    <div class="card">
      <div class="card-head"><h2>${h(t('Parking map'))}</h2>${legend()}</div>
      ${lotMap(d.spaces, { selected: S.ui.selectedSpace })}
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-head"><h2>${h(t('Space management'))}</h2><span class="sub">${h(t('Temporary designation on an existing general bay; it returns to the pool at the deadline.'))}</span></div>
      <div class="row wrap" style="margin-bottom:10px">
        <select class="input" id="vip-code" style="max-width:160px">${d.spaces.filter(s => s.kind === 'GENERAL').map(s => `<option value="${s.code}">${s.code}</option>`).join('')}</select>
        <input class="input" id="vip-note" placeholder="${h(t('VIP note'))}" style="max-width:220px">
        <select class="input" id="vip-due" style="max-width:170px"><option value="60">${h(t('Release deadline'))}: +1h</option><option value="180">+3h</option><option value="480">+8h</option></select>
        <button class="btn sm primary" id="vip-set">${h(t('Designate VIP'))}</button>
      </div>
      <div class="table-wrap scroll-y"><table>
        <thead><tr><th>${h(t('Space'))}</th><th>${h(t('Space type'))}</th><th>${h(t('Zone'))}</th><th>${h(t('Status'))}</th><th>${h(t('Charger'))}</th><th>${h(t('VIP'))}</th><th class="right">${h(t('Actions'))}</th></tr></thead>
        <tbody>${d.spaces.map(s => `<tr>
          <td><b>${h(s.code)}</b></td><td class="small">${h(s.kind)}</td><td class="small">${h(s.zone)}</td><td>${statusBadge(s.status)}</td>
          <td>${s.kind === 'EV' ? `<select class="input" data-charger="${s.code}" style="padding:3px 6px;font-size:12px"><option value="OPERATIONAL" ${s.charging_ok ? 'selected' : ''}>${h(t('Operational'))}</option><option value="FAULT" ${!s.charging_ok ? 'selected' : ''}>${h(t('Fault'))}</option></select>` : '<span class="muted">—</span>'}</td>
          <td>${s.vip ? `<span class="badge vip">VIP</span> <span class="tiny muted">${h(s.vip_note || '')} → ${fmtTime(s.vip_until)}</span>` : '<span class="muted small">—</span>'}</td>
          <td class="right nowrap">
            ${s.status === 'OUT_OF_SERVICE' ? `<button class="btn xs" data-restore="${s.code}">${h(t('Restore to service'))}</button>` : `<button class="btn xs" data-out="${s.code}" ${s.status === 'OCCUPIED' ? 'disabled' : ''}>${h(t('Mark out of service'))}</button>`}
            ${s.vip ? `<button class="btn xs" data-vipoff="${s.code}">${h(t('Release VIP'))}</button>` : ''}
          </td></tr>`).join('')}</tbody>
      </table></div>
    </div>`;

  el.querySelectorAll('[data-space]').forEach(sp => sp.onclick = () => { S.ui.selectedSpace = sp.dataset.space; renderView(); });
  $('#vip-set', el).onclick = async () => {
    try {
      const code = $('#vip-code', el).value, mins = Number($('#vip-due', el).value);
      const r = await api(`/api/admin/vip/${code}`, { method: 'POST', body: { note: $('#vip-note', el).value || 'VIP guest', until: now() + mins * 60000, reservationId: null } });
      toast(`${code}: ${L(r.message)}`, 'ok'); await reload();
    } catch (e) { toast(e.text || e.message, 'bad'); }
  };
  el.querySelectorAll('[data-vipoff]').forEach(b => b.onclick = async () => { try { await api(`/api/admin/vip/${b.dataset.vipoff}`, { method: 'DELETE' }); toast('✓', 'ok'); await reload(); } catch (e) { toast(e.text, 'bad'); } });
  el.querySelectorAll('[data-out]').forEach(b => b.onclick = async () => { try { await api(`/api/admin/spaces/${b.dataset.out}`, { method: 'POST', body: { baseStatus: 'OUT_OF_SERVICE' } }); await reload(); } catch (e) { toast(e.text, 'bad'); } });
  el.querySelectorAll('[data-restore]').forEach(b => b.onclick = async () => { try { await api(`/api/admin/spaces/${b.dataset.restore}`, { method: 'POST', body: { baseStatus: 'AVAILABLE' } }); await reload(); } catch (e) { toast(e.text, 'bad'); } });
  el.querySelectorAll('[data-charger]').forEach(sel => sel.onchange = async () => { try { await api(`/api/admin/spaces/${sel.dataset.charger}`, { method: 'POST', body: { chargerStatus: sel.value } }); toast('✓', 'ok'); await reload(); } catch (e) { toast(e.text, 'bad'); } });
}

/* -------------------------------------------------------------- security */
function tabSecurity(el) {
  const d = S.data;
  const denied = (d.recentGate || []).filter(g => g.decision !== 'ALLOW');
  const cam = d.recentCamera || [];
  el.innerHTML = `
    <div class="grid g4" style="margin-bottom:16px">
      <div class="kpi"><div class="lbl">${h(t('Active sessions'))}</div><div class="val">${d.activeSessions.length}</div></div>
      <div class="kpi bad"><div class="lbl">${h(t('Rejected entries'))}</div><div class="val">${denied.length}</div></div>
      <div class="kpi warn"><div class="lbl">${h(t('Waiting list'))}</div><div class="val">${d.waitlist.length}</div></div>
      <div class="kpi"><div class="lbl">${h(t('Upcoming reservations'))}</div><div class="val">${d.upcoming.filter(r => r.status === 'CONFIRMED').length}</div></div>
    </div>
    <div class="grid g2">
      <div class="card">
        <div class="card-head"><h2>${h(t('Gate events'))}</h2><span class="sub">${h(t('Simulated'))}</span></div>
        <div class="table-wrap scroll-y"><table><thead><tr><th>${h(t('Time'))}</th><th>${h(t('Direction'))}</th><th>${h(t('Plate'))}</th><th>${h(t('Decision'))}</th><th>${h(t('Reason'))}</th></tr></thead>
          <tbody>${(d.recentGate || []).map(g => `<tr><td>${fmtTime(g.created_at)}</td><td>${h(g.direction)}</td><td class="mono">${h(g.plate || '')}</td><td>${g.decision === 'ALLOW' ? `<span class="badge ok">${h(t('ALLOW'))}</span>` : `<span class="badge bad">${h(t('DENY'))}</span>`}${g.override ? ' <span class="badge warn">override</span>' : ''}</td><td class="small muted">${h(g.reason || '')}</td></tr>`).join('') || `<tr><td colspan="5" class="muted">${h(t('No data'))}</td></tr>`}</tbody></table></div>
      </div>
      <div class="card">
        <div class="card-head"><h2>${h(t('Camera events'))}</h2><span class="sub">ANPR confidence · KB decision</span></div>
        <div class="table-wrap scroll-y"><table><thead><tr><th>${h(t('Time'))}</th><th>${h(t('Plate'))}</th><th class="right">${h(t('Confidence'))}</th><th>${h(t('Decision'))}</th><th>${h(t('Reason'))}</th></tr></thead>
          <tbody>${cam.map(c => `<tr><td>${fmtTime(c.created_at)}</td><td class="mono">${h(c.plate_text || '')}</td><td class="right">${c.confidence != null ? Number(c.confidence).toFixed(2) : '—'}</td><td><span class="badge ${c.decision === 'ALLOW' ? 'ok' : c.decision === 'DENY' ? 'bad' : 'warn'}">${h(c.decision)}</span></td><td class="small muted">${h(c.reason || '')}</td></tr>`).join('') || `<tr><td colspan="5" class="muted">${h(t('No data'))}</td></tr>`}</tbody></table></div>
      </div>
    </div>
    <div class="grid g2" style="margin-top:16px">
      <div class="card">
        <div class="card-head"><h2>${h(t('Upcoming reservations'))}</h2></div>
        <div class="table-wrap scroll-y"><table><thead><tr><th>${h(t('Code'))}</th><th>${h(t('Space'))}</th><th>${h(t('Actor'))}</th><th>${h(t('Plate'))}</th><th>${h(t('Arrival'))}</th><th>${h(t('Status'))}</th><th></th></tr></thead>
          <tbody>${d.upcoming.map(r => `<tr><td class="mono">${h(r.code)}</td><td><b>${h(r.space_code)}</b></td><td class="small">${h(r.user_name)}</td><td class="mono">${h(r.plate)}</td><td>${fmtDateTime(r.arrival_ts)}</td><td>${resBadge(r.status)}</td><td><button class="btn xs" data-rcancel="${r.id}">✕</button></td></tr>`).join('') || `<tr><td colspan="7" class="muted">${h(t('No data'))}</td></tr>`}</tbody></table></div>
      </div>
      <div class="card">
        <div class="card-head"><h2>${h(t('Waiting list'))}</h2></div>
        <div class="table-wrap scroll-y"><table><thead><tr><th>#</th><th>${h(t('Actor'))}</th><th>${h(t('Plate'))}</th><th>${h(t('Status'))}</th><th>${h(t('Position'))}</th><th>${h(t('Offer expires'))}</th></tr></thead>
          <tbody>${d.waitlist.map((w, i) => `<tr><td>${i + 1}</td><td class="small">${h(w.user_name)} <span class="muted">(${h(w.category)})</span></td><td class="mono">${h(w.plate)}</td><td><span class="badge ${w.status === 'WAITING' ? 'warn' : w.status === 'OFFERED' ? 'info' : ''}">${h(w.status)}</span></td><td>${w.priority_score?.toFixed(2)}</td><td>${w.offer_expires_at ? fmtTime(w.offer_expires_at) : '—'}</td></tr>`).join('') || `<tr><td colspan="6" class="muted">${h(t('No data'))}</td></tr>`}</tbody></table></div>
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-head"><h2>${h(t('Admin emergency override'))}</h2><span class="demo-tag">audited</span></div>
      <div class="row wrap">
        <input class="input mono" id="ov-plate" placeholder="AA-123-BB" style="max-width:170px">
        <input class="input" id="ov-reason" placeholder="${h(t('Override reason (required)'))}" style="max-width:420px">
        <button class="btn danger sm" id="ov-go">${h(t('Override entry (audited)'))}</button>
      </div>
      <div class="tiny muted" style="margin-top:6px">${h(t('An administrator can have an audited emergency override, but it must not become an ordinary alternative to reservations.'))}</div>
    </div>`;

  el.querySelectorAll('[data-rcancel]').forEach(b => b.onclick = async () => { try { await api(`/api/reservations/${b.dataset.rcancel}/cancel`, { method: 'POST' }); toast('✓', 'ok'); await reload(); } catch (e) { toast(e.text, 'bad'); } });
  $('#ov-go', el).onclick = async () => {
    try { const r = await api('/api/gate/entry', { method: 'POST', body: { plate: $('#ov-plate', el).value, method: 'OVERRIDE', reason: $('#ov-reason', el).value } });
      toast(`${r.decision} ${r.rule || ''}`, r.decision === 'ALLOW' ? 'ok' : 'bad'); await reload(); } catch (e) { toast(e.text, 'bad'); }
  };
}

/* --------------------------------------------------------------- pricing */
function tabPricing(el) {
  const d = S.data, tariffs = d.tariffs;
  el.innerHTML = `
    <div class="grid g2">
      <div class="card">
        <div class="card-head"><h2>${h(t('Category rates'))}</h2><span class="badge accent">${h(t('Ceiling'))} ${gel(tariffs.cap)}</span></div>
        <div class="table-wrap"><table><thead><tr><th>${h(t('Actor'))}</th><th>${h(t('Rate (GEL/hour)'))}</th><th></th></tr></thead>
          <tbody>${Object.values(tariffs.rates).map(r => `<tr><td><b>${h(r.label)}</b> <span class="muted small">(${h(r.category)})</span></td>
            <td><input class="input" type="number" min="0" step="0.1" value="${(r.hourly_rate_tetri / 100).toFixed(2)}" data-rate="${h(r.category)}" style="max-width:130px"></td>
            <td class="right"><button class="btn xs" data-saverate="${h(r.category)}">${h(t('Save'))}</button></td></tr>`).join('')}</tbody></table>
        <div class="tiny muted" style="margin-top:8px">${h(t('The 8.00 GEL ceiling applies to the whole visit including EV charging and is enforced by the backend.'))}</div>
      </div>
      <div class="card">
        <div class="card-head"><h2>${h(t('Time-of-day multipliers'))}</h2><span class="sub">${h(t('Minutes'))} 0–1440</span></div>
        <div class="table-wrap"><table><thead><tr><th>${h(t('Period'))}</th><th>${h(t('Start'))}</th><th>${h(t('End'))}</th><th>${h(t('Multiplier'))}</th><th></th></tr></thead>
          <tbody>${tariffs.periods.map(p => `<tr><td class="small">${h(p.name)}</td>
            <td><input class="input" type="number" value="${p.start_min}" data-pstart="${p.id}" style="max-width:80px"></td>
            <td><input class="input" type="number" value="${p.end_min}" data-pend="${p.id}" style="max-width:80px"></td>
            <td><input class="input" type="number" step="0.05" value="${(p.multiplier_bp / 10000).toFixed(2)}" data-pmult="${p.id}" style="max-width:90px"></td>
            <td class="right"><button class="btn xs" data-saveperiod="${p.id}">${h(t('Save'))}</button></td></tr>`).join('')}</tbody></table></div>
        <div class="tiny muted" style="margin-top:8px">${h(t('Time period'))}: 08:00–11:00 · 11:00–14:00 peak · 14:00–17:00 · 17:00–21:00 · night. ${h(t('Every stay is split minute-by-minute across the periods it actually covers.'))}</div>
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-head"><h2>${h(t('Demand bands'))}</h2><span class="sub">${h(t('Demand multiplier'))} = f(${h(t('Occupancy forecast at arrival'))})</span></div>
      <div class="table-wrap"><table><thead><tr><th>${h(t('From %'))}</th><th>${h(t('To %'))}</th><th>${h(t('Multiplier'))}</th><th>${h(t('Actor'))}</th><th></th></tr></thead>
        <tbody>${tariffs.bands.map(b => `<tr>
          <td><input class="input" type="number" value="${b.min_pct}" data-bmin="${b.id}" style="max-width:90px"></td>
          <td><input class="input" type="number" value="${b.max_pct}" data-bmax="${b.id}" style="max-width:90px"></td>
          <td><input class="input" type="number" step="0.05" value="${(b.multiplier_bp / 10000).toFixed(2)}" data-bmult="${b.id}" style="max-width:90px"></td>
          <td class="small">${h(b.label)}</td><td class="right"><button class="btn xs" data-saveband="${b.id}">${h(t('Save'))}</button></td></tr>`).join('')}</tbody></table></div>
      <div class="msg info" style="margin-top:12px" ><b>P = min(8.00, Σ (Mᵢ / 60) · R꜀ · Tᵢ · Dᵢ + E)</b> — Mᵢ minutes in period i, R꜀ category rate, Tᵢ time multiplier, Dᵢ demand multiplier, E EV charging. Integer tetri, exact rational rounding, ceiling enforced by the backend.</div>
    </div>`;

  el.querySelectorAll('[data-saverate]').forEach(b => b.onclick = async () => {
    const cat = b.dataset.saverate, val = Number($(`[data-rate="${cat}"]`, el).value);
    try { await api('/api/admin/tariffs', { method: 'POST', body: { category: cat, hourlyRateTetri: Math.round(val * 100) } }); toast('✓', 'ok'); await reload(); } catch (e) { toast(e.text, 'bad'); }
  });
  el.querySelectorAll('[data-saveperiod]').forEach(b => b.onclick = async () => {
    const id = b.dataset.saveperiod;
    try { await api(`/api/admin/periods/${id}`, { method: 'POST', body: { startMin: Number($(`[data-pstart="${id}"]`, el).value), endMin: Number($(`[data-pend="${id}"]`, el).value), multiplierBp: Math.round(Number($(`[data-pmult="${id}"]`, el).value) * 10000) } }); toast('✓', 'ok'); await reload(); } catch (e) { toast(e.text, 'bad'); }
  });
  el.querySelectorAll('[data-saveband]').forEach(b => b.onclick = async () => {
    const id = b.dataset.saveband;
    try { await api(`/api/admin/bands/${id}`, { method: 'POST', body: { minPct: Number($(`[data-bmin="${id}"]`, el).value), maxPct: Number($(`[data-bmax="${id}"]`, el).value), multiplierBp: Math.round(Number($(`[data-bmult="${id}"]`, el).value) * 10000) } }); toast('✓', 'ok'); await reload(); } catch (e) { toast(e.text, 'bad'); }
  });
}

/* -------------------------------------------------------------- settings */
const SETTING_FIELDS = [
  ['grace_minutes', 'Grace period (min)'], ['early_window_minutes', 'Early arrival window (min)'], ['max_price_tetri', 'Price ceiling'],
  ['ev_charge_tetri_per_hour', 'EV charge (tetri/hour)'], ['waitlist_offer_minutes', 'Waitlist offer (min)'], ['min_reservation_minutes', 'Minimum duration (min)'],
  ['max_reservation_hours', 'Maximum duration (hours)'], ['reservation_horizon_days', 'Reservation horizon (days)'], ['anpr_auto_threshold', 'ANPR auto threshold'],
  ['anpr_secondary_threshold', 'ANPR secondary threshold'], ['extend_demand_limit_pct', 'Extensions: refuse above forecast occupancy (%)'], ['gate_open_seconds', 'Gate open seconds'], ['min_billing_minutes', 'Minimum billable minutes'],
  ['w1_utilization', 'Utilisation weight'], ['w2_fairness', 'Fairness weight'], ['w3_waiting', 'Waiting weight'], ['w4_conflicts', 'Conflicts weight'],
];
function tabSettings(el) {
  const s = S.data.settings;
  el.innerHTML = `
    <div class="card">
      <div class="card-head"><h2>${h(t('Settings'))}</h2><span class="sub">${h(t('Rules enforced by backend'))}</span></div>
      <div class="grid g3">
        ${SETTING_FIELDS.map(([k, label]) => `<div class="field"><label>${h(t(label))}</label><input class="input" type="number" step="any" data-set="${k}" value="${h(s[k] ?? '')}"></div>`).join('')}
        <div class="field"><label>${h(t('Block unpaid balances'))}</label><select class="input" data-set="block_unpaid_users"><option value="0" ${s.block_unpaid_users == 0 ? 'selected' : ''}>${h(t('No'))}</option><option value="1" ${s.block_unpaid_users == 1 ? 'selected' : ''}>${h(t('Yes'))}</option></select></div>
      </div>
      <div class="row" style="margin-top:14px"><button class="btn primary" id="set-save">${h(t('Save'))}</button></div>
    </div>`;
  $('#set-save', el).onclick = async () => {
    const patch = {};
    $$('[data-set]', el).forEach(i => patch[i.dataset.set] = i.value);
    try { await api('/api/admin/settings', { method: 'POST', body: patch }); toast('✓', 'ok'); await reload(); } catch (e) { toast(e.text, 'bad'); }
  };
}

/* -------------------------------------------------------------- analytics */
function tabAnalytics(el) {
  const a = S.data.analytics;
  if (!a) { el.innerHTML = `<div class="card"><span class="spinner"></span></div>`; api('/api/analytics').then(r => { S.data.analytics = r; renderView(); }); return; }
  const days = a.byDay.map(([k, v]) => ({ label: k.slice(5), v }));
  const maxDay = Math.max(1, ...days.map(d => d.v));
  const hours = a.byHour.map((v, i) => ({ h: i, v }));
  const maxHour = Math.max(1, ...a.byHour);
  const ml = a.ai.ml;
  el.innerHTML = `
    <div class="grid g4">
      <div class="kpi"><div class="lbl">${h(t('Utilisation'))}</div><div class="val">${a.utilizationPct}%</div></div>
      <div class="kpi ok"><div class="lbl">${h(t('Revenue (14 days)'))}</div><div class="val">${gel(a.revenueTetri)}</div></div>
      <div class="kpi warn"><div class="lbl">${h(t('No-show rate'))}</div><div class="val">${pct(a.noShowRate * 100, 1)}</div></div>
      <div class="kpi"><div class="lbl">${h(t('Avg duration'))}</div><div class="val">${a.avgDurationMin} <small>${h(t('min'))}</small></div><div class="sub">${h(t('Ceiling hits'))}: ${a.tariffCapHits}</div></div>
    </div>
    <div class="grid g2" style="margin-top:16px">
      <div class="card">
        <div class="card-head"><h2>${h(t('Entries by hour'))}</h2><span class="sub">${a.sessions} ${h(t('Sessions'))}</span></div>
        <svg class="chart" viewBox="0 0 620 170">${hours.map(({ h: hh, v }) => `<rect x="${30 + hh * 24}" y="${150 - (v / maxHour) * 120}" width="16" height="${(v / maxHour) * 120}" rx="3" fill="var(--accent)" opacity="${v ? .85 : .18}"/><text x="${38 + hh * 24}" y="164" font-size="8.5" text-anchor="middle" fill="var(--muted)">${hh}</text>`).join('')}<line x1="24" y1="150" x2="610" y2="150" stroke="var(--line)"/></svg>
      </div>
      <div class="card">
        <div class="card-head"><h2>${h(t('Reservations per day'))}</h2><span class="sub">14 days</span></div>
        <div class="row" style="align-items:flex-end;height:140px;gap:6px">${days.map(d => `<div class="grow center" title="${d.label}: ${d.v}"><div style="height:${(d.v / maxDay) * 110}px;background:linear-gradient(180deg,var(--accent),#0ea5e9);border-radius:5px 5px 2px 2px;min-height:3px"></div><div class="tiny muted">${h(d.label.slice(3))}</div></div>`).join('')}</div>
      </div>
    </div>
    <div class="grid g3" style="margin-top:16px">
      <div class="card"><div class="card-head"><h2>${h(t('Status distribution'))}</h2></div>${Object.entries(a.statusCounts).map(([k, v]) => `<div class="stat-line"><span>${resBadge(k)}</span><b>${v}</b></div>`).join('') || `<div class="muted">${h(t('No data'))}</div>`}</div>
      <div class="card"><div class="card-head"><h2>${h(t('Category mix'))}</h2></div>${Object.entries(a.categoryMix).map(([k, v]) => `<div class="stat-line"><span>${h(k)}</span><b>${v}</b></div>`).join('') || `<div class="muted">${h(t('No data'))}</div>`}</div>
      <div class="card"><div class="card-head"><h2>${h(t('Model quality (held-out 25%)'))}</h2></div>
        <div class="stat-line"><span>${h(t('Occupancy MAE'))}</span><b>${ml.occupancy.mae} ${h(t('min')) === 'min' ? '' : ''}</b></div>
        <div class="stat-line"><span>${h(t('Occupancy'))} RMSE</span><b>${ml.occupancy.rmse}</b></div>
        <div class="stat-line"><span>${h(t('Duration'))} MAE</span><b>${ml.duration.mae} ${h(t('min'))}</b></div>
        <div class="stat-line"><span>${h(t('No-show'))} AUC</span><b>${ml.noShow.auc}</b></div>
        <div class="stat-line"><span>${h(t('No-show'))} accuracy</span><b>${pct(ml.noShow.accuracy * 100, 1)}</b></div>
        <div class="tiny muted">${h(t('Model quality (held-out 25%)'))}: n=${ml.occupancy.samples}, ${h(t('Trained on 70 days of simulated history: gradient-boosted trees for occupancy and duration, logistic regression for no-shows.'))}</div>
      </div>
    </div>`;
}

/* ------------------------------------------------------------------ audit */
function tabAudit(el) {
  const logs = S.data.audit || [];
  el.innerHTML = `<div class="card">
    <div class="card-head"><h2>${h(t('Audit log'))}</h2><span class="sub">${logs.length}</span></div>
    <div class="table-wrap scroll-y" style="max-height:70vh"><table><thead><tr><th>${h(t('Time'))}</th><th>${h(t('Actor'))}</th><th>${h(t('Action'))}</th><th>${h(t('Entity'))}</th><th>${h(t('Detail'))}</th></tr></thead>
      <tbody>${logs.map(l => `<tr><td class="nowrap small">${fmtDateTime(l.created_at)}</td><td class="small">${h(l.actor_name)}</td><td><span class="badge ${['GATE_OVERRIDE', 'EXTENSION_REJECTED', 'PAYMENT_FAILED', 'RESERVATION_NO_SHOW', 'SPACE_ANOMALY_ALERT'].includes(l.action) ? 'warn' : ''}">${h(l.action)}</span></td><td class="small muted">${h(l.entity || '')} ${h(l.entity_id || '')}</td><td class="tiny mono muted" style="max-width:420px;overflow-wrap:anywhere">${h(l.detail_json || '')}</td></tr>`).join('')}</tbody></table></div></div>`;
}

/* ------------------------------------------------------------- simulation */
function tabSimulation(el) {
  const clockNow = S.data.stats.clock;
  el.innerHTML = `
    <div class="grid g2">
      <div class="card">
        <div class="card-head"><h2>${h(t('Simulation clock'))}</h2><span class="badge accent mono">${new Date(clockNow).toLocaleString()}</span></div>
        <p class="small muted">${h(t('Shift the server clock to demonstrate grace periods, no-shows, extensions and overstay.'))}</p>
        <div class="row wrap">
          <button class="btn" data-shift="900000">${h(t('+15 minutes'))}</button>
          <button class="btn" data-shift="3600000">${h(t('+1 hour'))}</button>
          <button class="btn danger" data-shift="reset">${h(t('Reset clock'))}</button>
        </div>
        <div class="msg info" style="margin-top:12px">${h(t('Grace period (min)'))}: ${S.data.settings.grace_minutes} · ${h(t('Early arrival window (min)'))}: ${S.data.settings.early_window_minutes}</div>
      </div>
      <div class="card">
        <div class="card-head"><h2>${h(t('Model quality (held-out 25%)'))}</h2></div>
        <div class="row wrap">
          <button class="btn" id="sim-retrain">${h(t('Retrain ML models'))}</button>
          <button class="btn danger" id="sim-reset">${h(t('Reset demo data'))}</button>
        </div>
        <div class="msg info" style="margin-top:12px">${h(t('All operations that would need real cameras, barriers or a bank are simulated: plate photos, gate opening and payment. The database, rules and prices are real.')).replace(t('All operations that would need real cameras, barriers or a bank are simulated: plate photos, gate opening and payment. The database, rules and prices are real.'), '')}
          <b>${h(t('Demo mode'))}</b> — gate opening (${h(t('Simulated'))}), payment (${h(t('Simulated'))}), ANPR (${h(t('Simulated'))} client-side NN).</div>
      </div>
    </div>`;
  el.querySelectorAll('[data-shift]').forEach(b => b.onclick = async () => {
    try { await api('/api/admin/clock', { method: 'POST', body: b.dataset.shift === 'reset' ? { reset: true } : { shiftMs: Number(b.dataset.shift) } }); await reload(); } catch (e) { toast(e.text, 'bad'); }
  });
  $('#sim-retrain', el).onclick = async () => { try { const r = await api('/api/admin/retrain', { method: 'POST' }); toast(`ML ✓ AUC ${r.metrics.noShow.auc}`, 'ok'); await reload(); } catch (e) { toast(e.text, 'bad'); } };
  $('#sim-reset', el).onclick = async () => { if (!confirm(t('Reset demo data') + '?')) return; try { await api('/api/admin/reset-demo', { method: 'POST' }); toast('✓', 'ok'); await reload(); } catch (e) { toast(e.text, 'bad'); } };
}

/* ================================================================ EVENTS */
registerView('events', {
  title: () => t('Events'),
  render(el) {
    const d = S.data;
    const canManage = ['ADMIN', 'ORGANIZER'].includes(S.user.role);
    const defaultStart = new Date(now() + 86400000); defaultStart.setHours(14, 0, 0, 0);
    el.innerHTML = `
      <div class="card">
        <div class="card-head"><div><h2>${h(t('Conference and lecture demand'))}</h2><div class="sub">${h(t('Attendees do not equal vehicles: the model asks for the expected number of vehicles and allocates only that many bays.'))}</div></div></div>
        <div class="msg info">${h(t('Lecture start times'))}: 09:00 · 11:15 · 13:30 · 15:45 · 18:00 · 20:05</div>
      </div>
      <div class="grid g2">
        <div class="card">
          <div class="card-head"><h2>${h(t('Upcoming events'))}</h2>${canManage ? `<span class="demo-tag">organizer</span>` : ''}</div>
          ${d.events.length ? d.events.slice().sort((a, b) => a.starts_at - b.starts_at).map(ev => `
            <div style="border:1px solid var(--line);border-radius:12px;padding:12px;margin-bottom:10px">
              <div class="row between"><b>${h(ev.title)}</b><span class="badge ${ev.status === 'ALLOCATED' ? 'ok' : 'info'}">${h(ev.status)}</span></div>
              <div class="small muted">${fmtDateTime(ev.starts_at)} – ${fmtTime(ev.ends_at)} · ${ev.attendees} ${h(t('Attendees'))} · ${ev.expected_vehicles} ${h(t('Expected vehicles'))} · ${ev.vip_required} ${h(t('VIP spaces'))}</div>
              <div class="row wrap" style="margin-top:8px">
                <button class="btn xs" data-cap="${ev.id}">${h(t('Capacity check'))}</button>
                ${canManage ? `<button class="btn xs primary" data-alloc="${ev.id}">${h(t('Allocate event bays'))}</button>` : ''}
              </div>
              <div id="ev-${ev.id}" class="small" style="margin-top:8px"></div>
            </div>`).join('') : `<div class="muted small">${h(t('No upcoming events.'))}</div>`}
        </div>
        <div class="col">
          ${canManage ? `<div class="card">
            <div class="card-head"><h2>${h(t('Create event'))}</h2></div>
            <div class="field"><label>${h(t('Title'))}</label><input class="input" id="ev-title" placeholder="Conference"></div>
            <div class="grid g2" style="margin-top:8px">
              <div class="field"><label>${h(t('Starts'))}</label><input class="input" type="datetime-local" id="ev-start" value="${new Date(defaultStart).toISOString().slice(0, 16)}"></div>
              <div class="field"><label>${h(t('Ends'))}</label><input class="input" type="datetime-local" id="ev-end" value="${new Date(defaultStart.getTime() + 4 * 3600000).toISOString().slice(0, 16)}"></div>
              <div class="field"><label>${h(t('Attendees'))}</label><input class="input" type="number" id="ev-att" value="35"></div>
              <div class="field"><label>${h(t('Expected vehicles'))}</label><input class="input" type="number" id="ev-veh" value="8"></div>
              <div class="field"><label>${h(t('VIP spaces'))}</label><input class="input" type="number" id="ev-vip" value="1"></div>
            </div>
            <button class="btn primary" style="margin-top:10px" id="ev-create">${h(t('Create event'))}</button>
          </div>` : ''}
          <div class="card">
            <div class="card-head"><h2>${h(t('Capacity check'))}</h2></div>
            <div class="grid g2">
              <div class="field"><label>${h(t('Starts'))}</label><input class="input" type="datetime-local" id="cap-from" value="${new Date(defaultStart).toISOString().slice(0, 16)}"></div>
              <div class="field"><label>${h(t('Ends'))}</label><input class="input" type="datetime-local" id="cap-to" value="${new Date(defaultStart.getTime() + 4 * 3600000).toISOString().slice(0, 16)}"></div>
              <div class="field"><label>${h(t('Number of vehicles'))}</label><input class="input" type="number" id="cap-veh" value="35"></div>
            </div>
            <button class="btn" style="margin-top:10px" id="cap-run">${h(t('Capacity check'))}</button>
            <div id="cap-out" style="margin-top:10px"></div>
          </div>
        </div>
      </div>`;

    const showCap = (c, mount) => {
      mount.innerHTML = `<div class="msg ${c.unaccommodated ? 'warn' : 'ok'}"><b>${h(t('Available in window'))}: ${c.available}</b> — ${h(t('General'))} ${c.general} · EV ${c.ev} · ${h(t('Accessible'))} ${c.accessible}<br>
        ${h(t('Allocated'))}: ${c.allocatable} · <b>${h(t('Cannot be accommodated'))}: ${c.unaccommodated}</b> · ${h(t('Protected confirmations'))}: ${c.confirmedProtected}<div class="tiny" style="margin-top:4px">${h(t('Confirmed reservations are never taken away.'))}</div></div>`;
    };
    el.querySelectorAll('[data-cap]').forEach(b => b.onclick = async () => {
      const ev = d.events.find(e => e.id === Number(b.dataset.cap));
      try { const c = await api(`/api/events/capacity?from=${ev.starts_at}&to=${ev.ends_at}&vehicles=${ev.expected_vehicles}`); showCap(c, $(`#ev-${ev.id}`, el)); } catch (e) { toast(e.text, 'bad'); }
    });
    el.querySelectorAll('[data-alloc]').forEach(b => b.onclick = async () => {
      try { const r = await api(`/api/events/${b.dataset.alloc}/allocate`, { method: 'POST', body: {} });
        toast(L(r.message), r.unaccommodated ? 'bad' : 'ok');
        $(`#ev-${b.dataset.alloc}`, el).innerHTML = `<div class="msg ${r.unaccommodated ? 'warn' : 'ok'}">${h(L(r.message))} · ${h(t('Allocated'))}: ${r.allocated.length} · VIP: ${h(r.vipDesignated.join(', ') || '—')}</div>`;
        await refresh();
      } catch (e) { toast(e.text, 'bad'); }
    });
    $('#cap-run', el) && ($('#cap-run', el).onclick = async () => {
      try { const c = await api(`/api/events/capacity?from=${new Date($('#cap-from', el).value).getTime()}&to=${new Date($('#cap-to', el).value).getTime()}&vehicles=${Number($('#cap-veh', el).value)}`); showCap(c, $('#cap-out', el)); } catch (e) { toast(e.text, 'bad'); }
    });
    $('#ev-create', el) && ($('#ev-create', el).onclick = async () => {
      try {
        await api('/api/events', { method: 'POST', body: { title: $('#ev-title', el).value, startsAt: new Date($('#ev-start', el).value).getTime(), endsAt: new Date($('#ev-end', el).value).getTime(), attendees: Number($('#ev-att', el).value), expectedVehicles: Number($('#ev-veh', el).value), vipRequired: Number($('#ev-vip', el).value) } });
        toast('✓', 'ok'); await reload();
      } catch (e) { toast(e.text, 'bad'); }
    });
  },
});

/* ============================================================= WORKFLOWS */
function flow(nodes) { return `<div class="flow">${nodes.map((n, i) => `${i ? '<span class="arrow">→</span>' : ''}<span class="node ${n[1] || ''}">${h(n[0])}</span>`).join('')}</div>`; }
registerView('workflows', {
  title: () => t('Workflows'),
  render(el) {
    el.innerHTML = `
      <div class="card"><div class="card-head"><div><h2>${h(t('BPMN workflows'))}</h2><div class="sub">${h(t('Swimlanes: User · System (rules, AI, database) · Gate/Security. Gateways are exclusive: every path re-checks the business rules.'))}</div></div></div>
        <div class="warn-box">${h(t('The gate is a simulation. Cameras are replaced by uploaded photos processed by the in-browser neural network; payment is simulated. The database, rules, reservation and pricing logic are real.'))}</div>
      </div>
      <div class="grid g2">
        <div class="card"><div class="card-head"><h2>${h(t('Reservation & entry'))}</h2><span class="badge accent">BPMN A</span></div>
          <div class="small muted" style="margin-bottom:6px">User</div>
          ${flow([['Start', 'start'], ['Sign in & choose vehicle'], ['Choose arrival / departure'], ['Confirm quote'], ['Arrive & show plate / QR']])}
          <div class="small muted" style="margin:10px 0 6px">System</div>
          ${flow([['Validate interval'], ['KB: RB-01…RB-15', 'gw'], ['Search compatible bays', 'gw'], ['Optimize / assign bay'], ['Compute price (cap 8₾)'], ['Commit atomically (no overlap)'], ['ANPR → confidence', 'gw']])}
          ${flow([['No bay → waitlist', 'end'], ['Confidence ≥ 0.95 → AUTO', 'gw'], ['0.80–0.95 → QR', 'gw'], ['< 0.80 → manual', 'end']])}
          <div class="small muted" style="margin:10px 0 6px">Gate / Security</div>
          ${flow([['Reservation CONFIRMED → CHECKED_IN'], ['Session ACTIVE · bay OCCUPIED'], ['Manual / QR verification']])}
        </div>
        <div class="card"><div class="card-head"><h2>${h(t('Extension'))}</h2><span class="badge accent">BPMN B</span></div>
          ${flow([['User requests extension'], ['KB: status active', 'gw'], ['Conflict on bay?', 'gw'], ['Forecast/demand allows?', 'gw']])}
          ${flow([['Rejected → release at current departure', 'end'], ['Approved → new departure'], ['Re-quote at current tariff'], ['Update reservation + session'], ['Audit EXTENSION_APPROVED']])}
          <hr>
          <div class="card-head"><h2>${h(t('Exit & payment'))}</h2></div>
          ${flow([['Plate at exit (camera)'], ['Find ACTIVE session', 'gw'], ['Actual duration'], ['Split by period · locked quote'], ['+ extensions · + overstay'], ['Cap 8.00₾'], ['Simulated payment', 'gw']])}
          ${flow([['Paid → COMPLETED', 'start'], ['Failed → UNPAID balance, bay still released', 'end'], ['Offer bay to waitlist']])}
        </div>
      </div>
      <div class="card"><div class="card-head"><h2>${h(t('Exception paths'))}</h2></div>
        <div class="grid g2">
          ${[['Timer: reservation expires after the grace period'], ['Cancellation releases the bay and promotes the waiting list'], ['No-show marks the reservation and offers the bay'], ['Error: camera or gate service unavailable → manual verification'], ['Maintenance: bay or charger out of service → excluded from offers'], ['Overstay: planned departure passed → current tariff + admin alert'], ['Unpaid exit: space released immediately, balance recorded']].map(([x]) => `<div class="stat-line"><span>${h(t(x))}</span><span class="badge warn">exception</span></div>`).join('')}
        </div>
      </div>`;
  },
});
