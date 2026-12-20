// User-facing views: dashboard, lot map, reserve, my reservations, gate & ANPR, exit billing.
import { S, t, L, h, gel, pct, mult, api, refresh, toast, registerView, statusBadge, resBadge, traceList, qrSvg, sparkline, lotMap, legend, fmtTime, fmtDate, fmtDateTime, fmtDur, relTime, now, pick } from './core.js';
import * as NN from './neural.js';

export const reload = async () => { await refresh(); renderCurrent(); };
let currentRender = () => {};
export function setRenderCurrent(fn) { currentRender = fn; }
function renderCurrent() { currentRender(); }

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function localInputValue(ts, withDate = false) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return withDate ? `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` : `${p(d.getHours())}:${p(d.getMinutes())}`;
}
function readDateTime(dateStr, timeStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
}
function myActiveRes() { return (S.data?.myReservations || []).find(r => ['CONFIRMED', 'CHECKED_IN', 'PENDING'].includes(r.status)); }

/* ============================================================ DASHBOARD */
registerView('dashboard', {
  title: () => t('Overview'),
  render(el) {
    const d = S.data, st = d.stats, f = d.forecast;
    const active = myActiveRes();
    const isAdmin = S.user.role === 'ADMIN';
    el.innerHTML = `
      <div class="grid g4">
        <div class="kpi"><div class="lbl">${h(t('Total spaces'))}</div><div class="val">${st.total}</div><div class="sub">${st.general.total} ${h(t('General'))} · 3 EV · 2 ACC</div></div>
        <div class="kpi ok"><div class="lbl">${h(t('Available'))}</div><div class="val">${st.available}</div><div class="sub">EV ${st.ev.free}/${st.ev.total} · ACC ${st.accessible.free}/${st.accessible.total}</div></div>
        <div class="kpi bad"><div class="lbl">${h(t('Occupied'))}</div><div class="val">${st.occupied}</div><div class="sub">${h(t('Occupancy now'))}: ${st.occupancyPct}%</div></div>
        <div class="kpi accent"><div class="lbl">${h(t('Reserved'))}</div><div class="val">${st.reserved}</div><div class="sub">${h(t('VIP designated'))}: ${st.vip} · ${h(t('Out of service'))}: ${st.outOfService}</div></div>
      </div>

      <div class="grid g-2-1">
        <div class="card">
          <div class="card-head"><div><h2>${h(t('Parking map'))}</h2><div class="sub">${h(t('Indicative layout — a physical site survey is required before deployment.'))}</div></div>
            ${legend()}</div>
          ${lotMap(d.spaces, { selected: S.ui.selectedSpace })}
        </div>
        <div class="col">
          <div class="card">
            <div class="card-head"><h2>${h(t('Forecast +60 min'))}</h2><span class="badge accent">${h(t('Confidence'))} ${pct(f.confidence * 100)}</span></div>
            <div class="row between" style="align-items:flex-end">
              <div><div class="val" style="font-size:30px;font-weight:800">${pct(f.pct)}</div><div class="sub muted small">${f.p60} / 39 · ${h(t('Confidence'))} ${pct(f.confidence * 100)}</div></div>
              <div class="small muted right">+30 ${pct(f.pct30)}<br>+120 ${pct(f.pct120)}</div>
            </div>
            <div class="bar" style="margin:10px 0 4px"><i style="width:${Math.min(100, f.pct)}%"></i></div>
            <div class="tiny muted">80% ${h(t('Confidence'))} interval: ${f.band.low}–${f.band.high} ${h(t('spaces'))}</div>
          </div>
          <div class="card">
            <div class="card-head"><h2>${h(t('Current reservation'))}</h2></div>
            ${active ? `
              <div class="row between"><b class="mono">${h(active.code)}</b> ${resBadge(active.status)}</div>
              <dl class="kv" style="margin-top:8px">
                <dt>${h(t('Space'))}</dt><dd>${h(active.space_code)} <span class="muted small">(${h(active.space_kind)})</span></dd>
                <dt>${h(t('Arrival'))}</dt><dd>${fmtDateTime(active.arrival_ts)} <span class="muted small">${relTime(active.arrival_ts)}</span></dd>
                <dt>${h(t('Expected departure'))}</dt><dd>${fmtDateTime(active.departure_ts)}</dd>
                <dt>${h(t('Quoted price'))}</dt><dd>${gel(active.quoted_total)}</dd>
                <dt>${h(t('Plate'))}</dt><dd class="mono">${h(active.vehicle_plate || active.plate || '')}</dd>
              </dl>
              <div class="row wrap" style="margin-top:10px">
                <button class="btn sm primary" data-go="reservations">${h(t('My Reservations'))}</button>
                <button class="btn sm" data-go="gate">${h(t('Gate & ANPR'))}</button>
              </div>
            ` : `<div class="muted small">${h(t('No active reservation'))}</div><button class="btn sm primary" style="margin-top:10px" data-go="reserve">${h(t('Reserve'))}</button>`}
          </div>
        </div>
      </div>

      ${d.myOffers?.length ? `<div class="card" style="border-color:var(--warn)"><div class="card-head"><h2>${h(t('Waiting list offer'))}</h2><span class="badge warn">${h(t('Offer expires'))} ${fmtTime(d.myOffers[0].offer_expires_at)}</span></div>
        <p class="small muted">${h(t('A bay has been released for you. Accept it to confirm the reservation.'))}</p>
        ${d.myOffers.map(o => `<div class="row between"><div><b>${h(o.reservation?.space_code || '')}</b> · ${fmtDateTime(o.reservation?.arrival_ts)} – ${fmtTime(o.reservation?.departure_ts)} · ${gel(o.reservation?.quoted_total)}</div>
          <div class="row"><button class="btn sm ok" data-wl="${o.id}" data-accept="1">${h(t('Accept'))}</button><button class="btn sm" data-wl="${o.id}" data-accept="0">${h(t('Decline'))}</button></div></div>`).join('')}
      </div>` : ''}

      <div class="grid g4">
        <div class="kpi"><div class="lbl">${h(t("Today's reservations"))}</div><div class="val">${d.today.reservations}</div></div>
        <div class="kpi warn"><div class="lbl">${h(t('No-shows today'))}</div><div class="val">${d.today.noShows}</div></div>
        <div class="kpi ok"><div class="lbl">${h(t('Revenue today'))}</div><div class="val">${gel(d.today.revenueTetri)}</div></div>
        <div class="kpi"><div class="lbl">${h(t('Active sessions'))}</div><div class="val">${d.today.activeSessions}</div></div>
      </div>

      <div class="grid g2">
        <div class="card">
          <div class="card-head"><h2>${h(t('Upcoming reservations'))}</h2>${isAdmin ? `<button class="btn xs" data-go="admin">${h(t('Admin'))}</button>` : ''}</div>
          <div class="table-wrap scroll-y"><table><thead><tr><th>${h(t('Code'))}</th><th>${h(t('Space'))}</th><th>${h(t('Arrival'))}</th><th>${h(t('Expected departure'))}</th><th>${h(t('Plate'))}</th>${isAdmin ? `<th>${h(t('Actor'))}</th>` : ''}<th>${h(t('Status'))}</th></tr></thead><tbody>
            ${(d.upcoming || []).slice(0, 12).map(r => `<tr><td class="mono">${h(r.code)}</td><td><b>${h(r.space_code)}</b></td><td>${fmtDateTime(r.arrival_ts)}</td><td>${fmtDateTime(r.departure_ts)}</td><td class="mono">${h(r.plate)}</td>${isAdmin ? `<td class="small">${h(r.user_name)}</td>` : ''}<td>${resBadge(r.status)}</td></tr>`).join('') || `<tr><td colspan="7" class="muted">${h(t('No data'))}</td></tr>`}
          </tbody></table></div>
        </div>
        <div class="card">
          <div class="card-head"><h2>${h(t('Recent gate activity'))}</h2><span class="demo-tag">${h(t('Simulated'))}</span></div>
          <div class="table-wrap scroll-y"><table><thead><tr><th>${h(t('Time'))}</th><th>${h(t('Direction'))}</th><th>${h(t('Plate'))}</th><th>${h(t('Decision'))}</th></tr></thead><tbody>
            ${(d.recentGate || []).slice(0, 12).map(g => `<tr><td>${fmtTime(g.created_at)}</td><td>${h(g.direction)}</td><td class="mono">${h(g.plate || '')}</td><td>${g.decision === 'ALLOW' ? `<span class="badge ok">${h(t('ALLOW'))}</span>` : `<span class="badge bad">${h(t('DENY'))}</span>`} <span class="tiny muted">${h((g.reason || '').split(':')[0])}</span></td></tr>`).join('') || `<tr><td colspan="4" class="muted">${h(t('No data'))}</td></tr>`}
          </tbody></table></div>
        </div>
      </div>`;

    el.querySelectorAll('[data-go]').forEach(b => b.onclick = () => { location.hash = '#' + b.dataset.go; });
    el.querySelectorAll('[data-space]').forEach(sp => sp.onclick = () => { S.ui.selectedSpace = sp.dataset.space; location.hash = '#map'; });
    el.querySelectorAll('[data-wl]').forEach(b => b.onclick = async () => {
      try { const r = await api(`/api/waitlist/${b.dataset.wl}/respond`, { method: 'POST', body: { accept: b.dataset.accept === '1' } });
        toast(b.dataset.accept === '1' ? t('Confirmed') : t('Decline'), 'ok'); await reload();
      } catch (e) { toast(e.text || e.message, 'bad'); }
    });
  },
});

/* ================================================================== MAP */
registerView('map', {
  title: () => t('Lot Map'),
  render(el) {
    const d = S.data, sel = S.ui.selectedSpace;
    const s = d.spaces.find(x => x.code === sel);
    el.innerHTML = `
      <div class="grid g-2-1">
        <div class="card">
          <div class="card-head"><div><h2>${h(t('Parking map'))}</h2><div class="sub">${h(t('Indicative layout — a physical site survey is required before deployment.'))}</div></div>${legend()}</div>
          ${lotMap(d.spaces, { selected: sel })}
          <div class="row wrap" style="margin-top:14px">
            <span class="badge ok">${h(t('Free'))} ${d.stats.available}</span>
            <span class="badge info">${h(t('Booked'))} ${d.stats.reserved}</span>
            <span class="badge bad">${h(t('Occupied'))} ${d.stats.occupied}</span>
            <span class="badge">${h(t('Out of service'))} ${d.stats.outOfService}</span>
            <span class="badge vip">${h(t('VIP'))} ${d.stats.vip}</span>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><h2>${h(t('Space'))} ${sel ? h(sel) : ''}</h2></div>
          ${s ? `
            <dl class="kv">
              <dt>${h(t('Space type'))}</dt><dd>${h(s.kind)}</dd>
              <dt>${h(t('Zone'))}</dt><dd>${h(s.zone)}</dd>
              <dt>${h(t('Status'))}</dt><dd>${statusBadge(s.status)}</dd>
              <dt>${h(t('Charger'))}</dt><dd>${s.kind === 'EV' ? (s.charging_ok ? `<span class="badge ok">${h(t('Operational'))}</span>` : `<span class="badge bad">${h(t('Fault'))}</span>`) : '—'}</dd>
              <dt>${h(t('VIP'))}</dt><dd>${s.vip ? `<span class="badge vip">VIP</span> <span class="small muted">${h(s.vip_note || '')} → ${fmtTime(s.vip_until)}</span>` : t('None')}</dd>
            </dl>
            ${s.kind === 'EV' && !s.charging_ok ? `<div class="msg warn" style="margin-top:10px">${h(t('Charger out of service — not offered as an operational charging bay.'))}</div>` : ''}
            ${s.status === 'OCCUPIED' && s.session ? `<div class="msg info" style="margin-top:10px">${h(t('Session'))} #${s.session.id} · ${h(t('Entered'))} ${fmtTime(s.session.entry_ts)} · ${h(t('Expected departure'))} ${fmtTime(s.session.planned_departure)}</div>` : ''}
            ${s.hold ? `<div class="msg info" style="margin-top:10px">${h(t('Reserved'))} ${fmtTime(s.hold.arrival_ts)} – ${fmtTime(s.hold.departure_ts)} · ${h(s.hold.code)}</div>` : ''}
          ` : `<div class="muted small">${h(t('Select a space on the map to see details.'))}</div>`}
          <hr>
          <button class="btn primary" data-go="reserve" ${s && s.status === 'AVAILABLE' && (!s.kind || s.kind === 'GENERAL') && !s.vip ? `data-space="${h(s.code)}"` : 'disabled'}>${h(t('Reserve'))}</button>
        </div>
      </div>`;
    el.querySelectorAll('[data-space]').forEach(sp => sp.onclick = () => { S.ui.selectedSpace = sp.dataset.space; renderCurrent(); });
    el.querySelectorAll('[data-go]').forEach(b => b.onclick = () => {
      if (b.dataset.space) S.ui.reserveSpace = b.dataset.space;
      location.hash = '#' + b.dataset.go;
    });
  },
});

/* =============================================================== RESERVE */
function reserveDefaults() {
  const t0 = Math.ceil((now() + 5 * 60000) / (15 * 60000)) * 15 * 60000;
  if (!S.ui.rf) S.ui.rf = { vehicleId: null, date: localInputValue(t0, true), start: localInputValue(t0), end: localInputValue(t0 + 2 * 3600000), spaceCode: S.ui.reserveSpace || '', preview: null, result: null, waitlisted: null };
  S.ui.rf.spaceCode = S.ui.reserveSpace || S.ui.rf.spaceCode || '';
  S.ui.reserveSpace = '';
  return S.ui.rf;
}

registerView('reserve', {
  title: () => t('Reserve'),
  render(el) {
    const rf = reserveDefaults();
    const d = S.data;
    if (!d.vehicles) d.vehicles = [];
    const vehicles = d.myVehicles || [];
    if (!rf.vehicleId && vehicles.length) rf.vehicleId = vehicles[0].id;
    const from = readDateTime(rf.date, rf.start), to = readDateTime(rf.date, rf.end);
    const pv = rf.preview, res = rf.result, wl = rf.waitlisted;
    const fc = d.forecast;

    el.innerHTML = `
      <div class="grid g-1-2">
        <div class="col">
          <div class="card">
            <div class="card-head"><h2>${h(t('New reservation'))}</h2><span class="demo-tag">${h(t('Rules enforced by backend'))/*en*/}</span></div>
            ${vehicles.length ? `
            <div class="field"><label>${h(t('Vehicle'))}</label>
              <select class="input" id="rf-veh">${vehicles.map(v => `<option value="${v.id}" ${v.id === rf.vehicleId ? 'selected' : ''}>${h(v.plate)} · ${h(t(v.vehicle_type === 'electric' ? 'Electric' : v.vehicle_type === 'hybrid' ? 'Hybrid' : v.vehicle_type === 'diesel' ? 'Diesel' : 'Petrol'))}${v.is_ev ? ' ⚡' : ''}${v.accessible_permit ? ' ♿' : ''}</option>`).join('')}</select>
            </div>` : `<div class="msg warn">${h(t('Add a vehicle first.'))}</div>`}
            <div class="grid g2" style="margin-top:10px">
              <div class="field" style="grid-column:1/-1"><label>${h(t('Date'))}</label><input class="input" type="date" id="rf-date" value="${rf.date}"></div>
              <div class="field"><label>${h(t('Start'))}</label><input class="input" type="time" step="300" id="rf-start" value="${rf.start}"></div>
              <div class="field"><label>${h(t('End'))}</label><input class="input" type="time" step="300" id="rf-end" value="${rf.end}"></div>
            </div>
            <div class="field" style="margin-top:10px"><label>${h(t('Preferred bay (optional)'))}</label>
              <select class="input" id="rf-space"><option value="">${h(t('Any compatible bay (nearest first)'))}</option>
                ${['GENERAL', 'EV', 'ACCESSIBLE'].map(k => d.spaces.filter(s => s.kind === k && s.status !== 'OUT_OF_SERVICE' && !s.vip).map(s => `<option value="${s.code}" ${rf.spaceCode === s.code ? 'selected' : ''}>${s.code} · ${k}${s.kind === 'EV' && !s.charging_ok ? ' (charger ' + h(t('Fault')) + ')' : ''}</option>`).join('')).join('')}
              </select></div>
            <div class="row wrap" style="margin-top:12px">
              <button class="btn primary" id="rf-preview" ${vehicles.length ? '' : 'disabled'}>${h(t('Preview & price'))}</button>
              <button class="btn sm" data-quick="60">+1h</button><button class="btn sm" data-quick="120">+2h</button><button class="btn sm" data-quick="180">+3h</button>
            </div>
          </div>

          <div class="card">
            <div class="card-head"><h2>${h(t('My vehicles'))}</h2></div>
            ${vehicles.length ? `<div class="table-wrap"><table><tbody>${vehicles.map(v => `<tr><td class="mono"><b>${h(v.plate)}</b></td><td>${h(t(v.vehicle_type))}</td><td>${v.is_ev ? '⚡ EV' : ''} ${v.accessible_permit ? '♿' : ''}</td><td class="right"><button class="btn xs" data-del-veh="${v.id}">${h(t('Remove'))}</button></td></tr>`).join('')}</tbody></table></div>` : `<div class="muted small">—</div>`}
            <hr>
            <div class="grid g2">
              <div class="field"><label>${h(t('Plate'))}</label><input class="input" id="v-plate" placeholder="AA-123-BB"></div>
              <div class="field"><label>${h(t('Vehicle type'))}</label><select class="input" id="v-type"><option value="petrol">${h(t('Petrol'))}</option><option value="diesel">${h(t('Diesel'))}</option><option value="hybrid">${h(t('Hybrid'))}</option><option value="electric">${h(t('Electric'))}</option></select></div>
              <div class="field"><label>${h(t('Make'))}</label><input class="input" id="v-make" placeholder="Toyota"></div>
              <div class="field"><label>${h(t('Model'))}</label><input class="input" id="v-model" placeholder="Corolla"></div>
            </div>
            <button class="btn sm" style="margin-top:10px" id="v-add">${h(t('Add'))}</button>
            ${S.user.accessible_permit ? `<span class="tiny muted" style="margin-left:8px">♿ ${h(t('Accessible'))} ✓</span>` : ''}
          </div>
        </div>

        <div class="col">
          ${res ? `
          <div class="card" style="border-color:var(--ok)">
            <div class="card-head"><h2>${h(t('Reservation confirmed.'))}</h2><span class="badge ok">${h(t('CONFIRMED'))}</span></div>
            <div class="row" style="gap:18px;align-items:flex-start;flex-wrap:wrap">
              <div>
                <dl class="kv">
                  <dt>${h(t('Code'))}</dt><dd class="mono">${h(res.reservation.code)}</dd>
                  <dt>${h(t('Space'))}</dt><dd><b>${h(res.reservation.space_code)}</b> (${h(res.reservation.space_kind)})</dd>
                  <dt>${h(t('Arrival'))}</dt><dd>${fmtDateTime(res.reservation.arrival_ts)}</dd>
                  <dt>${h(t('Expected departure'))}</dt><dd>${fmtDateTime(res.reservation.departure_ts)}</dd>
                  <dt>${h(t('Quoted price'))}</dt><dd>${gel(res.reservation.quoted_total)}</dd>
                  <dt>${h(t('Confidence'))}</dt><dd class="mono small">${h(res.reservation.access_token)}</dd>
                </dl>
                <div class="tiny muted" style="margin-top:8px">${h(t('Enter the gate within the arrival window (early window and grace period apply).'))}</div>
              </div>
              <div class="center">${qrSvg(res.reservation.qr_token)}<div class="tiny mono" style="margin-top:4px">${h(res.reservation.qr_token)}</div></div>
            </div>
            <div class="row" style="margin-top:12px"><button class="btn primary sm" data-go="gate">${h(t('Gate & ANPR'))}</button><button class="btn sm" data-go="reservations">${h(t('My Reservations'))}</button></div>
          </div>` : ''}

          ${wl ? `
          <div class="card" style="border-color:var(--warn)">
            <div class="card-head"><h2>${h(t('You are on the waiting list'))}</h2><span class="badge warn">${h(t('Position'))} ${wl.position}</span></div>
            <p class="small muted">${h(t('The system will never create an imaginary reservation. A bay is offered when one is released.'))}</p>
            ${wl.alternatives ? `<div class="msg info">${h(t('Alternative windows'))}: <b>${fmtDateTime(wl.alternatives.suggestedFrom)} – ${fmtTime(wl.alternatives.suggestedTo)}</b> · ${h(wl.alternatives.spaceCode)}</div>` : ''}
          </div>` : ''}

          ${pv ? `
          <div class="card">
            <div class="card-head"><h2>${h(t('Price estimate'))}</h2>${pv.eligible ? `<span class="badge ok">${h(t('Eligible'))}</span>` : `<span class="badge bad">${h(t('Not eligible'))}${pv.rule ? ' · ' + h(pv.rule) : ''}</span>`}</div>
            ${pv.space ? `<div class="row between" style="margin-bottom:8px"><div><div class="muted small">${h(t('Recommended bay'))}</div><div><b style="font-size:18px">${h(pv.space.code)}</b> <span class="small muted">${h(pv.space.kind)} · ${pv.space.distanceM} m</span> ${pv.space.vip ? '<span class="badge vip">VIP</span>' : ''}</div></div>
              <div class="right"><div class="val" style="font-size:26px;font-weight:800">${gel(pv.quote.totalTetri)}</div><div class="tiny muted">${pv.quote.minutes} ${h(t('Minutes'))} · ${mult(pv.quote.demandMultiplierBp)} ${h(t('Demand multiplier'))}</div></div></div>` : `<div class="msg bad">${h(L(pv.message) || t('No bay is free for the whole interval'))}</div>`}
            <div class="table-wrap" style="margin-top:8px"><table>
              <thead><tr><th>${h(t('Time period'))}</th><th class="right">${h(t('Minutes'))}</th><th class="right">${h(t('Multiplier'))}</th><th class="right">${h(t('Cost'))}</th></tr></thead>
              <tbody>${(pv.quote.lines || []).map(l => `<tr><td class="small">${h(l.name)}</td><td class="right">${Math.round(l.minutes)}</td><td class="right">${mult(l.multiplierBp)}</td><td class="right">${gel(l.tetri)}</td></tr>`).join('')}
              <tr><td colspan="3" class="small muted">${h(t('Base rate'))}: ${gel(pv.quote.rateTetriPerHour)}/h · ${h(t('Demand multiplier'))} ${mult(pv.quote.demandMultiplierBp)} (${h(pv.quote.bandLabel)})${pv.quote.evCostTetri ? ` · EV ${gel(pv.quote.evCostTetri)}` : ''}</td><td class="right"><b>${gel(pv.quote.totalTetri)}</b></td></tr>
              ${pv.quote.capApplied ? `<tr><td colspan="4" class="small" style="color:var(--warn)">${h(t('Ceiling applied'))}: ${h(t('Ceiling'))} ${gel(pv.quote.capTetri)} (raw ${gel(pv.quote.rawTotalTetri)})</td></tr>` : ''}
              </tbody></table></div>
            <div class="row wrap" style="margin-top:8px">
              <span class="badge">${h(t('Occupancy forecast at arrival'))} ${pct(pv.occupancyPct)}</span>
              <span class="badge">${h(t('Estimated stay'))} ~${pv.expectedDurationMin} ${h(t('min'))}</span>
              <span class="badge warn">${h(t('no-show risk'))} ${pct(pv.noShow.probability * 100)}</span>
            </div>
            ${pv.eligible ? `<div class="row wrap" style="margin-top:12px"><button class="btn primary" id="rf-confirm">${h(t('Confirm reservation'))}</button></div>` : `
              ${pv.alternatives ? `<div class="msg info" style="margin-top:10px">${h(t('Alternative windows'))}: <b>${fmtDateTime(pv.alternatives.suggestedFrom)} – ${fmtTime(pv.alternatives.suggestedTo)}</b> · ${h(pv.alternatives.spaceCode)} <button class="btn xs" id="rf-alt">${h(t('Apply'))}</button></div>` : ''}
              <div class="row wrap" style="margin-top:12px"><button class="btn" id="rf-wait">${h(t('Join waiting list'))}</button></div>`}
            <details style="margin-top:12px"><summary class="small muted" style="cursor:pointer">${h(t('Rules checked'))} (${pv.trace.length})</summary>${traceList(pv.trace)}</details>
          </div>` : `<div class="card"><div class="card-head"><h2>${h(t('Price estimate'))}</h2></div><p class="small muted">${h(t('Choose a vehicle and time window, then preview the price, the rule trace and the bay the allocator would pick.'))}</p>
            <div class="stat-line"><span>${h(t('Forecast +60 min'))}</span><b>${pct(fc.pct)}</b></div>
            <div class="stat-line"><span>${h(t('Available'))}</span><b>${d.stats.available} / ${d.stats.total}</b></div></div>`}
        </div>
      </div>`;

    el.querySelectorAll('[data-go]').forEach(b => b.onclick = () => { location.hash = '#' + b.dataset.go; });
    el.querySelectorAll('[data-quick]').forEach(b => b.onclick = () => {
      const f = readDateTime(rf.date, rf.start); rf.end = localInputValue(f + Number(b.dataset.quick) * 60000); S.ui.rf.preview = null; renderCurrent();
    });
    el.querySelectorAll('[data-del-veh]').forEach(b => b.onclick = async () => { try { await api(`/api/vehicles/${b.dataset.delVeh}`, { method: 'DELETE' }); await reload(); } catch (e) { toast(e.text, 'bad'); } });
    const grab = () => { rf.vehicleId = Number($('#rf-veh')?.value) || rf.vehicleId; rf.date = $('#rf-date')?.value || rf.date; rf.start = $('#rf-start')?.value || rf.start; rf.end = $('#rf-end')?.value || rf.end; rf.spaceCode = $('#rf-space')?.value || ''; };
    $$('#rf-veh,#rf-date,#rf-start,#rf-end,#rf-space', el).forEach(i => i.onchange = () => { grab(); rf.preview = null; });
    $('#rf-preview', el) && ($('#rf-preview', el).onclick = async () => {
      grab();
      try { rf.preview = await api('/api/reservations/preview', { method: 'POST', body: { vehicleId: rf.vehicleId, from, to } }); rf.result = null; rf.waitlisted = null; renderCurrent(); }
      catch (e) { toast(e.text || e.message, 'bad'); }
    });
    $('#rf-confirm', el) && ($('#rf-confirm', el).onclick = async () => {
      try {
        const r = await api('/api/reservations', { method: 'POST', body: { vehicleId: rf.vehicleId, from, to, spaceCode: pv.space?.code || rf.spaceCode || null, acceptWaitlist: true } });
        if (r.waitlisted) { rf.waitlisted = r; rf.result = null; } else { rf.result = r; rf.preview = null; rf.waitlisted = null; }
        await refresh(); renderCurrent();
      } catch (e) { toast(e.text || e.message, 'bad'); }
    });
    $('#rf-wait', el) && ($('#rf-wait', el).onclick = async () => {
      try {
        const r = await api('/api/reservations', { method: 'POST', body: { vehicleId: rf.vehicleId, from, to, spaceCode: rf.spaceCode || null, acceptWaitlist: true } });
        if (r.waitlisted) { rf.waitlisted = r; rf.preview = null; } else { rf.result = r; rf.preview = null; }
        await refresh(); renderCurrent();
      } catch (e) { toast(e.text || e.message, 'bad'); }
    });
    $('#rf-alt', el) && ($('#rf-alt', el).onclick = async () => {
      try {
        const a = pv.alternatives;
        const r = await api('/api/reservations', { method: 'POST', body: { vehicleId: rf.vehicleId, from: a.suggestedFrom, to: a.suggestedTo, spaceCode: a.spaceCode, acceptWaitlist: false } });
        rf.result = r; rf.preview = null; await refresh(); renderCurrent();
      } catch (e) { toast(e.text || e.message, 'bad'); }
    });
    $('#v-add', el) && ($('#v-add', el).onclick = async () => {
      try {
        const v = await api('/api/vehicles', { method: 'POST', body: { plate: $('#v-plate').value, vehicleType: $('#v-type').value, make: $('#v-make').value, model: $('#v-model').value } });
        S.data.myVehicles = [...(S.data.myVehicles || []), v.vehicle]; rf.vehicleId = v.vehicle.id; toast(t('Add') + ' ✓', 'ok'); await reload();
      } catch (e) { toast(e.text || e.message, 'bad'); }
    });
  },
});

/* ======================================================= MY RESERVATIONS */
registerView('reservations', {
  title: () => t('My Reservations'),
  render(el) {
    const list = S.data.myReservations || [];
    const nowTs = now();
    el.innerHTML = `
      <div class="card">
        <div class="card-head"><div><h2>${h(t('My Reservations'))}</h2><div class="sub">${h(t('Extension re-priced at the current tariff; the original interval keeps its locked quote.'))}</div></div>
          <button class="btn sm primary" data-go="reserve">${h(t('Reserve'))}</button></div>
        <div class="table-wrap"><table>
          <thead><tr><th>${h(t('Code'))}</th><th>${h(t('Space'))}</th><th>${h(t('Plate'))}</th><th>${h(t('Arrival'))}</th><th>${h(t('Expected departure'))}</th><th>${h(t('Quoted price'))}</th><th>${h(t('Status'))}</th><th class="right">${h(t('Actions'))}</th></tr></thead>
          <tbody>${list.map(r => {
            const active = ['CONFIRMED', 'CHECKED_IN', 'PENDING'].includes(r.status);
            return `<tr>
              <td><b class="mono">${h(r.code)}</b><div class="tiny muted">${r.extension_count ? r.extension_count + ' ' + h(t('extensions')) : ''}</div></td>
              <td><b>${h(r.space_code)}</b><div class="tiny muted">${h(r.space_kind)}</div></td>
              <td class="mono">${h(r.plate)}</td>
              <td>${fmtDateTime(r.arrival_ts)}<div class="tiny muted">${relTime(r.arrival_ts)}</div></td>
              <td>${fmtDateTime(r.departure_ts)}</td>
              <td>${gel(r.quoted_total)}</td>
              <td>${resBadge(r.status)}</td>
              <td class="right nowrap">
                ${active ? `<button class="btn xs" data-ext="${r.id}" data-min="30">+30m</button> <button class="btn xs" data-ext="${r.id}" data-min="60">+1h</button> <button class="btn xs" data-cancel="${r.id}">${h(t('Cancel reservation'))}</button>` : ''}
                ${r.status === 'CONFIRMED' ? `<button class="btn xs" data-qr="${h(r.qr_token)}">QR</button>` : ''}
              </td></tr>`;
          }).join('') || `<tr><td colspan="8" class="muted">${h(t('No reservations yet.'))}</td></tr>`}
          </tbody></table></div>
      </div>
      <div class="card" id="ext-panel"></div>`;

    el.querySelectorAll('[data-go]').forEach(b => b.onclick = () => location.hash = '#' + b.dataset.go);
    el.querySelectorAll('[data-cancel]').forEach(b => b.onclick = async () => {
      if (!confirm(t('Cancel reservation') + '?')) return;
      try { await api(`/api/reservations/${b.dataset.cancel}/cancel`, { method: 'POST' }); toast(t('CANCELLED'), 'ok'); await reload(); } catch (e) { toast(e.text || e.message, 'bad'); }
    });
    el.querySelectorAll('[data-qr]').forEach(b => b.onclick = () => toast(b.dataset.qr, ''));
    el.querySelectorAll('[data-ext]').forEach(b => b.onclick = async () => {
      const r = list.find(x => x.id === Number(b.dataset.ext));
      const nd = Math.max(r.departure_ts, nowTs) + Number(b.dataset.min) * 60000;
      try {
        const res = await api(`/api/reservations/${r.id}/extend`, { method: 'POST', body: { newDeparture: nd } });
        toast(res.approved ? `${t('Extension approved')} · +${gel(res.quote.totalTetri)}` : `${t('Extension refused')}: ${L(res.message)}`, res.approved ? 'ok' : 'bad');
        await reload();
      } catch (e) { toast(e.text || e.message, 'bad'); }
    });
  },
});

/* ================================================================= GATE */
function nnState() { if (!S.nn) S.nn = { mlp: null, accuracy: null, training: false, progress: '', last: null }; return S.nn; }

export async function ensureTrained() {
  const nn = nnState();
  if (nn.mlp) return nn.mlp;
  const r = await NN.trainModel();
  nn.mlp = r.mlp; nn.accuracy = r.accuracy; nn.loss = r.loss; nn.trainCount = r.trainCount; nn.testCount = r.testCount; nn.ms = r.ms;
  return nn.mlp;
}

function routeSvg(route, spaces) {
  if (!route || !route.path?.length) return '';
  const W = 84, H = 46;
  const X = (x) => 4 + x * 0.95, Y = (y) => H - 2 - y * 1.02;
  const path = route.path.map(p => `${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' ');
  const bays = spaces.map(s => `<rect x="${(X(s.x) - 1.4).toFixed(1)}" y="${(Y(s.y) - 1.4).toFixed(1)}" width="2.8" height="2.8" rx=".5" fill="${s.code === route.code ? 'var(--accent)' : s.status === 'OCCUPIED' ? 'var(--bad)' : s.status === 'RESERVED' ? 'var(--info)' : 'var(--ok)'}" opacity="${s.code === route.code ? 1 : .45}"/>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" style="max-height:230px">
    <rect x="0" y="0" width="${W}" height="${H}" fill="var(--panel-2)" rx="2"/>
    ${bays}
    <polyline points="${path}" fill="none" stroke="var(--accent)" stroke-width="1.1" stroke-linejoin="round" stroke-linecap="round" stroke-dasharray="1.6 1"/>
    ${route.path.map((p, i) => `<circle cx="${X(p.x).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="${i === 0 ? 1.5 : 0.7}" fill="${i === 0 ? 'var(--ink)' : 'var(--accent)'}"/>`).join('')}
    ${route.code ? `<text x="${X(route.path[route.path.length - 1].x)}" y="${Y(route.path[route.path.length - 1].y) - 3}" font-size="3" text-anchor="middle" fill="var(--accent)" font-weight="700">${h(route.code)}</text>` : ''}
  </svg>`;
}

registerView('gate', {
  title: () => t('Gate & ANPR'),
  render(el) {
    const tab = S.ui.gateTab || 'entry';
    const spaces = S.data.spaces;
    const last = S.ui.gateResult;
    el.innerHTML = `
      <div class="tabs"><button class="tab ${tab === 'entry' ? 'active' : ''}" data-tab="entry">${h(t('Entry control'))}</button><button class="tab ${tab === 'exit' ? 'active' : ''}" data-tab="exit">${h(t('Exit & billing'))}</button></div>
      ${tab === 'entry' ? entryHtml() : exitHtml()}
      <div id="gate-result">${last ? resultHtml(last) : ''}</div>`;
    renderNeuralWidget(el);

    el.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { S.ui.gateTab = b.dataset.tab; S.ui.gateResult = null; renderCurrent(); });
    const conf = $('#g-conf', el), plate = $('#g-plate', el);
    conf && (conf.oninput = () => $('#g-conf-val', el).textContent = Number(conf.value).toFixed(2));
    $('#g-enter', el) && ($('#g-enter', el).onclick = async () => {
      const method = $('#g-method', el).value;
      const body = { plate: plate.value, confidence: Number(conf.value), method };
      if (method === 'QR') body.qrToken = $('#g-qr', el).value;
      if (method === 'OVERRIDE') body.reason = $('#g-reason', el).value;
      try {
        const r = await api('/api/gate/entry', { method: 'POST', body });
        S.ui.gateResult = { kind: 'entry', ...r };
        await refresh(); renderCurrent();
      } catch (e) { toast(e.text || e.message, 'bad'); }
    });
    $('#g-qr-only', el) && ($('#g-qr-only', el).onclick = async () => {
      try { const r = await api('/api/gate/entry', { method: 'POST', body: { plate: plate.value || '', method: 'QR', qrToken: $('#g-qr', el).value } });
        S.ui.gateResult = { kind: 'entry', ...r }; await refresh(); renderCurrent(); } catch (e) { toast(e.text || e.message, 'bad'); }
    });
    $('#g-exit', el) && ($('#g-exit', el).onclick = async () => {
      try {
        const r = await api('/api/gate/exit', { method: 'POST', body: { plate: $('#x-plate', el).value, paymentOutcome: $('#x-pay', el).value } });
        S.ui.gateResult = { kind: 'exit', ...r }; await refresh(); renderCurrent();
      } catch (e) { toast(e.text || e.message, 'bad'); }
    });
    el.querySelectorAll('[data-xplate]').forEach(b => b.onclick = () => { $('#x-plate', el).value = b.dataset.xplate; });
    el.querySelectorAll('[data-settle]').forEach(b => b.onclick = async () => {
      try { await api(`/api/sessions/${b.dataset.settle}/settle`, { method: 'POST' }); toast('✓', 'ok'); await reload(); } catch (e) { toast(e.text || e.message, 'bad'); }
    });
  },
});

function entryHtml() {
  const nn = nnState();
  return `
  <div class="grid g2">
    <div class="card">
      <div class="card-head"><h2>${h(t('Entry control'))}</h2><span class="demo-tag">${h(t('Simulated'))} · ANPR + ${h(t('Gate'))}</span></div>
      <p class="small muted">${h(t('Only the gate service can authorise entry — the AI never opens the barrier.'))}</p>
      <div class="grid g2">
        <div class="field"><label>${h(t('Plate number'))}</label><input class="input mono" id="g-plate" placeholder="AA-123-BB" value="${h(S.ui.gatePlate || '')}"></div>
        <div class="field"><label>${h(t('Method'))}</label><select class="input" id="g-method">
          <option value="ANPR">ANPR (${h(t('Camera / photo review'))})</option><option value="QR">QR ${h(t('QR fallback'))}</option>${S.user.role === 'ADMIN' ? `<option value="OVERRIDE">${h(t('Admin emergency override'))}</option>` : ''}</select></div>
      </div>
      <div class="field" style="margin-top:10px"><label>${h(t('Recognition confidence'))}: <b id="g-conf-val">0.97</b></label>
        <input type="range" id="g-conf" min="0.30" max="0.995" step="0.005" value="0.97" style="width:100%">
        <div class="row between tiny muted"><span>0.30</span><span>${h(t('ANPR secondary threshold'))} 0.80</span><span>${h(t('ANPR auto threshold'))} 0.95</span><span>0.995</span></div>
      </div>
      <div class="field" style="margin-top:8px"><label>${h(t('QR token'))} (${h(t('QR fallback'))})</label><input class="input mono" id="g-qr" placeholder="QR-…"></div>
      ${S.user.role === 'ADMIN' ? `<div class="field" style="margin-top:8px"><label>${h(t('Override reason (required)'))}</label><input class="input" id="g-reason" placeholder="Emergency access…"></div>` : ''}
      <div class="row wrap" style="margin-top:12px">
        <button class="btn primary" id="g-enter">${h(t('Verify plate & request gate'))}</button>
        <button class="btn" id="g-qr-only">${h(t('Verify QR'))}</button>
      </div>
      <hr>
      <div class="tiny muted">${h(t('Entry'))} → RB-20…RB-26: plate format, confirmed reservation, status, arrival window (early ${S.data.config.graceMinutes}m / grace ${S.data.config.graceMinutes}m), plate match, bay available, confidence gate.</div>
    </div>
    <div class="card">
      <div class="card-head"><h2>${h(t('Neural plate recognition'))}</h2>${nn.accuracy != null ? `<span class="badge ok">${pct(nn.accuracy * 100, 1)}</span>` : ''}</div>
      <p class="small muted">${h(t('Choose a photo of a vehicle (or use a generated sample), recognise the plate, then verify it against the reservation.'))}</p>
      <div class="row wrap">
        <button class="btn sm ${nn.mlp ? '' : 'primary'}" id="nn-train">${nn.mlp ? h(t('Retrain ML models')).replace(t('Retrain ML models'), t('Train model')) : h(t('Train model'))} ${nn.mlp ? '' : '(~2s)'}</button>
        <label class="btn sm">${h(t('Upload a vehicle photo'))}<input type="file" accept="image/*" id="nn-file" class="hidden"></label>
        <button class="btn sm" id="nn-sample">${h(t('Use a generated sample'))}</button>
        <button class="btn sm" id="nn-read" ${nn.mlp ? '' : 'disabled'}>${h(t('Read plate from photo'))}</button>
      </div>
      <div class="canvas-box" style="margin-top:10px"><canvas id="nn-canvas" width="720" height="420" style="max-width:100%;height:auto"></canvas></div>
      <div id="nn-out" class="small" style="margin-top:8px"></div>
      <details style="margin-top:8px"><summary class="tiny muted" style="cursor:pointer">${h(t('Pipeline: grayscale → adaptive threshold → connected components → line grouping → glyph normalisation → MLP → plate format.'))}</summary>
        <div id="nn-debug" class="tiny mono muted" style="margin-top:6px;white-space:pre-wrap"></div></details>
    </div>
  </div>`;
}

function exitHtml() {
  const sessions = S.data.activeSessions || [];
  return `
  <div class="grid g2">
    <div class="card">
      <div class="card-head"><h2>${h(t('Exit & billing'))}</h2><span class="demo-tag">${h(t('Simulated'))} · ${h(t('Payment'))}</span></div>
      <div class="field"><label>${h(t('Plate number'))}</label><input class="input mono" id="x-plate" placeholder="AA-123-BB"></div>
      <div class="field" style="margin-top:8px"><label>${h(t('Simulate payment'))}</label><select class="input" id="x-pay"><option value="success">${h(t('Payment succeeds'))}</option><option value="fail">${h(t('Payment fails'))}</option></select></div>
      <button class="btn primary" id="g-exit" style="margin-top:12px">${h(t('Exit vehicle'))}</button>
      <hr>
      <div class="small muted">${h(t('Actual duration'))} → ${h(t('Time period'))} split → ${h(t('Base rate'))} × ${h(t('Multiplier'))} × ${h(t('Demand multiplier'))} + EV → ${h(t('Ceiling'))} 8.00 GEL</div>
    </div>
    <div class="card">
      <div class="card-head"><h2>${h(t('Active sessions'))}</h2><span class="badge">${sessions.length}</span></div>
      <div class="table-wrap scroll-y"><table><thead><tr><th>${h(t('Plate'))}</th><th>${h(t('Space'))}</th><th>${h(t('Entered'))}</th><th>${h(t('Expected departure'))}</th></tr></thead>
        <tbody>${sessions.map(s => `<tr><td class="mono"><button class="btn xs" data-xplate="${h(s.plate)}">${h(s.plate)}</button></td><td><b>${h(s.space_code)}</b></td><td>${fmtTime(s.entry_ts)}</td><td>${fmtTime(s.departure_ts)}</td></tr>`).join('') || `<tr><td colspan="4" class="muted">${h(t('No data'))}</td></tr>`}</tbody></table></div>
    </div>
  </div>`;
}

function resultHtml(r) {
  if (r.kind === 'exit') {
    if (r.decision === 'DENY') return `<div class="card"><div class="msg bad"><b>${h(t('Gate remains closed'))}</b> — ${h(L(r.message))}</div></div>`;
    const p = r.price;
    return `<div class="card" style="border-color:var(--ok)">
      <div class="card-head"><h2>${h(t('Exit & billing'))}</h2><span class="badge ${r.payment.status === 'PAID_SIMULATED' ? 'ok' : 'bad'}">${h(r.payment.status === 'PAID_SIMULATED' ? t('Paid (simulated)') : t('Unpaid'))}</span></div>
      <div class="msg ${r.payment.status === 'PAID_SIMULATED' ? 'ok' : 'warn'}">${h(L(r.message))}</div>
      <div class="grid g3" style="margin-top:10px">
        <div><div class="lbl small muted">${h(t('Actual duration'))}</div><b>${p.durationMin} ${h(t('min'))}${p.minApplied ? ` <span class="tiny muted">→ ${p.billedMin} ${h(t('min'))} ${h(t('billed'))}</span>` : ''}</b></div>
        <div><div class="lbl small muted">${h(t('Amount due'))}</div><b style="font-size:20px">${gel(p.totalTetri)}</b></div>
        <div><div class="lbl small muted">${h(t('Space'))}</div><b>${h(r.session?.space_code || '')} ✓ ${h(t('Space released immediately'))}</b></div>
      </div>
      <div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>${h(t('Price breakdown'))}</th><th class="right">${h(t('Minutes'))}</th><th class="right">${h(t('Cost'))}</th></tr></thead><tbody>
        ${p.parts.map(part => `<tr><td class="small">${part.kind === 'base' ? h(t('Rate (GEL/hour)')) + ' (locked)' : part.kind === 'extension' ? h(t('Extension')) : part.kind === 'minimum' ? h(t('Minimum billable minutes')) : h(t('Overstay priced at the current tariff'))}<div class="tiny muted">${part.lines.map(l => h(l.name) + ' ' + Math.round(l.minutes) + 'm').join(' · ')}</div></td><td class="right">${Math.round((part.to - part.from) / 60000)}</td><td class="right">${gel(part.tetri)}</td></tr>`).join('')}
        ${p.capApplied ? `<tr><td colspan="3" class="small" style="color:var(--warn)">${h(t('Ceiling applied'))} → ${gel(p.capTetri)} (raw ${gel(p.rawTotalTetri)})</td></tr>` : ''}
      </tbody></table></div>
      ${r.payment.status !== 'PAID_SIMULATED' ? `<button class="btn sm primary" style="margin-top:10px" data-settle="${r.session.id}">${h(t('Settle unpaid balance'))}</button>` : ''}
      ${r.waitlistOffer ? `<div class="msg info" style="margin-top:10px">${h(t('Waiting list offer'))} → #${r.waitlistOffer.waitlistId} · ${h(r.waitlistOffer.space)}</div>` : ''}
    </div>`;
  }
  const ok = r.decision === 'ALLOW';
  const allow = r.decision === 'ALLOW';
  const titleMap = { ALLOW: t('Gate authorised (simulated)'), DENY: t('Gate remains closed'), REQUIRE_SECONDARY: t('Secondary verification required'), REQUIRE_MANUAL: t('Manual verification required') };
  const cls = allow ? 'ok' : r.decision === 'DENY' ? 'bad' : 'warn';
  return `<div class="card" style="border-color:var(--${allow ? 'ok' : r.decision === 'DENY' ? 'bad' : 'warn'})">
    <div class="card-head"><h2>${h(t('Gate decision'))}</h2><span class="badge ${cls}">${h(r.decision)}</span></div>
    <div class="msg ${cls}"><b>${h(titleMap[r.decision] || r.decision)}</b>${r.rule ? ` · ${h(r.rule)}` : ''} — ${h(L(r.message) || '')}${r.hint ? `<div class="tiny" style="margin-top:4px">${h(L(r.hint))}</div>` : ''}</div>
    ${allow ? `
      <div class="grid g3" style="margin-top:12px">
        <div><div class="small muted">${h(t('Space'))}</div><b style="font-size:18px">${h(r.space?.code || '')}</b> <span class="small muted">${h(r.space?.kind || '')}</span></div>
        <div><div class="small muted">${h(t('Method'))}</div><b>${h(r.method)}</b>${r.gate?.simulated ? ` <span class="demo-tag">${h(t('Simulated'))}</span>` : ''}</div>
        <div><div class="small muted">${h(t('Session'))}</div><b>#${r.session?.id}</b> · ${fmtTime(r.session?.entry_ts || now())}</div>
      </div>
      <div class="grid g2" style="margin-top:12px">
        <div><div class="card-head"><h3>${h(t('Route to the assigned bay'))}</h3><span class="badge">${h(t('Distance'))} ${r.route?.distance} m</span></div>${routeSvg({ ...r.route, code: r.space?.code }, S.data.spaces)}</div>
        <div><div class="card-head"><h3>${h(t('Rules checked'))}</h3><span class="badge ok">${r.trace ? r.trace.filter(x => x.passed).length + '/' + r.trace.length : ''}</span></div>${traceList(r.trace)}</div>
      </div>` : `
      ${r.recommendation === 'QR' ? `<div class="field" style="margin-top:10px"><label>${h(t('QR fallback'))}</label><div class="row"><input class="input mono" id="g-qr2" placeholder="QR-…" value="${h(S.data.myReservations?.find(x => x.status === 'CONFIRMED')?.qr_token || '')}"><button class="btn sm" onclick="document.getElementById('g-qr').value=document.getElementById('g-qr2').value;document.getElementById('g-method').value='QR';document.getElementById('g-enter').click()">${h(t('Verify QR'))}</button></div></div>` : ''}
      <details style="margin-top:10px" open><summary class="small muted" style="cursor:pointer">${h(t('Rules checked'))}</summary>${traceList(r.trace)}</details>`}
  </div>`;
}

/* ------------------------------------------------------ neural OCR widget */
function renderNeuralWidget(el) {
  const canvas = $('#nn-canvas', el); if (!canvas) return;
  const nn = nnState();
  const out = $('#nn-out', el), dbg = $('#nn-debug', el);
  const draw = (img) => { const ctx = canvas.getContext('2d'); ctx.clearRect(0, 0, canvas.width, canvas.height); const s = Math.min(canvas.width / (img.naturalWidth || img.width), canvas.height / (img.naturalHeight || img.height)); const w = (img.naturalWidth || img.width) * s, hh = (img.naturalHeight || img.height) * s; ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - hh) / 2, w, hh); };
  const train = $('#nn-train', el);
  train && (train.onclick = async () => {
    train.disabled = true; train.innerHTML = `<span class="spinner"></span> ${h(t('Train model'))}…`;
    try {
      const r = await NN.trainModel();
      nn.mlp = r.mlp; nn.accuracy = r.accuracy; nn.ms = r.ms;
      toast(`${t('Train model')} ✓ ${pct(r.accuracy * 100, 1)} (${r.ms} ms)`, 'ok');
      renderCurrent();
    } catch (e) { toast(e.message, 'bad'); }
  });
  $('#nn-sample', el) && ($('#nn-sample', el).onclick = () => {
    const r = S.ui.gatePlate && /^[A-Z]{2}-\d{3}-[A-Z]{2}$/.test(S.ui.gatePlate) ? S.ui.gatePlate : (S.data.myReservations?.[0]?.plate || S.data.myVehicles?.[0]?.plate || 'AA-123-BB');
    NN.generatePlateSample(canvas, r, 3 + Math.floor(Math.random() * 50));
    S.ui.nnCanvasDirty = true;
    if (out) out.innerHTML = `<span class="muted">${h(t('Use a generated sample'))} · ${h(r)}</span>`;
  });
  $('#nn-file', el) && ($('#nn-file', el).onchange = (ev) => {
    const f = ev.target.files?.[0]; if (!f) return;
    const img = new Image(); img.onload = () => { draw(img); S.ui.nnImage = img; if (out) out.innerHTML = `<span class="muted">${h(f.name)}</span>`; }; img.src = URL.createObjectURL(f);
  });
  const read = $('#nn-read', el);
  read && (read.onclick = async () => {
    try {
      const mlp = await ensureTrained();
      if (!nn.mlp) { nn.mlp = mlp; }
      const src = S.ui.nnImage || canvas;
      const r = NN.recognizePlate(src, nn.mlp);
      nn.last = r;
      if (!r.plate) { out.innerHTML = `<div class="msg warn">${h(r.reason || 'No plate found')}${r.glyphs ? ' · ' + r.glyphs.length + ' glyphs' : ''}</div>`; dbg.textContent = JSON.stringify(r.debug); return; }
      S.ui.gatePlate = r.plate;
      const plateInput = $('#g-plate', el); if (plateInput) plateInput.value = r.plate;
      const conf = $('#g-conf', el); if (conf) { conf.value = r.confidence; $('#g-conf-val', el).textContent = Number(r.confidence).toFixed(2); }
      out.innerHTML = `<div class="row wrap"><span class="badge accent">${h(t('Recognised plate'))}: <b class="mono">${h(r.plate)}</b></span>
        <span class="badge ${r.confidence >= 0.95 ? 'ok' : r.confidence >= 0.8 ? 'warn' : 'bad'}">${h(t('Recognition confidence'))} ${pct(r.confidence * 100, 1)}</span></div>
        <div class="pill-list" style="margin-top:8px">${r.glyphs.map(g => `<span class="badge" title="${g.probs.map(p => p.ch + ' ' + p.p).join(', ')}">${h(g.ch)} <span class="muted">${Math.round(g.confidence * 100)}%</span></span>`).join('')}</div>`;
      dbg.textContent = JSON.stringify({ ...r.debug, glyphCount: r.glyphs.length }, null, 0);
    } catch (e) { toast(e.message, 'bad'); }
  });
  if (S.ui.nnImage) draw(S.ui.nnImage);
}
