// Shared client state, API client, formatting helpers and the view registry.
import { makeT, pick, KA } from './i18n.js';

export const S = {
  token: localStorage.getItem('sp_token') || null,
  user: null,
  lang: localStorage.getItem('sp_lang') || 'en',
  theme: localStorage.getItem('sp_theme') || 'light',
  view: localStorage.getItem('sp_view') || 'dashboard',
  data: null,
  ui: {},
  clockOffset: 0,
  get t() { return makeT(() => S.lang); },
};

export const t = (s, vars) => S.t(s, vars);
export const L = (obj) => pick(obj, S.lang);
export const h = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const gel = (tetri) => (Number(tetri || 0) / 100).toFixed(2) + ' GEL';
export const pct = (v, d = 0) => (v == null ? '—' : Number(v).toFixed(d) + '%');
export const mult = (bp) => '×' + (Number(bp || 0) / 10000).toFixed(2);

export function fmtTime(ts) { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
export function fmtDate(ts) { return new Date(ts).toLocaleDateString([], { day: '2-digit', month: 'short' }); }
export function fmtDateTime(ts) { return `${fmtDate(ts)} ${fmtTime(ts)}`; }
export function fmtDur(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  const hh = Math.floor(m / 60), mm = m % 60;
  return hh ? `${hh}h ${String(mm).padStart(2, '0')}m` : `${mm} ${t('min')}`;
}
export function relTime(ts) {
  const d = ts - now();
  const abs = Math.abs(d), m = Math.round(abs / 60000);
  const s = abs >= 86400000 ? `${Math.round(abs / 86400000)}d` : abs >= 3600000 ? `${Math.floor(abs / 3600000)}h ${Math.round((abs % 3600000) / 60000)}m` : `${m}m`;
  return d >= 0 ? `in ${s}` : `${s} ago`;
}
export const now = () => Date.now() + S.clockOffset;

export function toast(message, kind = '') {
  let box = document.getElementById('toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; box.className = 'toast'; document.body.appendChild(box); }
  const d = document.createElement('div'); d.className = kind; d.textContent = message;
  box.appendChild(d);
  setTimeout(() => d.remove(), 4200);
}

export class ApiError extends Error {
  constructor(status, payload) { super(payload?.detail?.message_en || payload?.error || 'error'); this.status = status; this.payload = payload; }
  get text() { const d = this.payload?.detail || {}; return S.lang === 'ka' ? (d.message_ka || d.message_en || this.message) : (d.message_en || d.message || 'Error'); }
}

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json', ...(S.token ? { Authorization: `Bearer ${S.token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let payload = null;
  try { payload = await res.json(); } catch { /* ignore */ }
  if (!res.ok) throw new ApiError(res.status, payload || {});
  return payload;
}

export async function refresh() {
  if (!S.token) return;
  const d = await api('/api/bootstrap');
  S.data = d; S.user = d.user;
  S.clockOffset = d.stats.clock - Date.now();
  return d;
}

export async function login(email, password) {
  const r = await api('/api/auth/login', { method: 'POST', body: { email, password } });
  S.token = r.token; S.user = r.user; localStorage.setItem('sp_token', r.token);
  await refresh();
}

export function logout() {
  S.token = null; S.user = null; S.data = null; localStorage.removeItem('sp_token');
  location.reload();
}

export function setLang(lang) { S.lang = lang; localStorage.setItem('sp_lang', lang); }
export function setTheme(theme) { S.theme = theme; localStorage.setItem('sp_theme', theme); applyTheme(); }
export function applyTheme() {
  document.documentElement.setAttribute('data-theme', S.theme === 'dark' ? 'dark' : 'light');
  document.documentElement.lang = S.lang;
}

/* --------------------------------------------------------------- registry */
export const views = {};
export function registerView(id, def) { views[id] = def; }

/* ------------------------------------------------------------- fragments */
export function statusBadge(status) {
  const map = { AVAILABLE: ['ok', 'Available'], OCCUPIED: ['bad', 'Occupied'], RESERVED: ['info', 'Reserved'], OUT_OF_SERVICE: ['', 'Out of service'] };
  const [cls, label] = map[status] || ['', status];
  return `<span class="badge ${cls}">${h(t(label))}</span>`;
}
export function resBadge(status) {
  const map = { CONFIRMED: 'info', CHECKED_IN: 'ok', COMPLETED: '', CANCELLED: '', EXPIRED: 'warn', NO_SHOW: 'bad', PENDING: 'warn', REJECTED: 'bad' };
  return `<span class="badge ${map[status] || ''}">${h(t(status))}</span>`;
}
export function traceList(trace, lang = S.lang) {
  if (!trace || !trace.length) return '';
  const seen = new Set();
  const rows = trace.filter(tr => { const k = tr.code; if (seen.has(k)) return false; seen.add(k); return true; });
  return `<ul class="trace">${rows.map(tr => {
    const cls = !tr.passed ? (tr.effect === 'REQUIRE' ? 'require' : 'fail') : 'pass';
    const icon = !tr.passed ? (tr.effect === 'REQUIRE' ? '!' : '✕') : '✓';
    return `<li class="${cls}"><span>${icon}</span><div><code>${h(tr.code)}</code> <span class="muted">${h(tr.stage || '')}</span> — ${h(tr.condition || '')}${tr.detail && !tr.passed ? `<div class="tiny">${h(tr.detail)}</div>` : ''}${tr.message && !tr.passed ? `<div class="tiny">${h(pick(tr.message, lang))}</div>` : ''}</div></li>`;
  }).join('')}</ul>`;
}
export function qrSvg(text) {
  // deterministic 9×9 matrix derived from the token (visual token, not a scannable QR)
  let hash = 2166136261; for (const ch of String(text)) { hash ^= ch.charCodeAt(0); hash = Math.imul(hash, 16777619); }
  let cells = '';
  for (let i = 0; i < 81; i++) { hash = Math.imul(hash ^ (hash >>> 13), 1274126177) >>> 0; const on = (hash & 1) === 1; cells += `<i class="${on ? 'on' : ''}"></i>`; }
  return `<div class="qr" title="${h(text)}">${cells}</div>`;
}
export function sparkline(points, { width = 620, height = 150, max = 39, label = (p) => p.label, value = (p) => p.pct, band = (p) => p.band } = {}) {
  if (!points?.length) return '';
  const pad = { l: 34, r: 10, t: 12, b: 24 };
  const iw = width - pad.l - pad.r, ih = height - pad.t - pad.b;
  const x = (i) => pad.l + (i / Math.max(1, points.length - 1)) * iw;
  const y = (v) => pad.t + ih - Math.min(1, v / max) * ih;
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(value(p))}`).join(' ');
  const area = `${line} L${x(points.length - 1).toFixed(1)},${pad.t + ih} L${pad.l},${pad.t + ih} Z`;
  const bandPts = points.filter(band);
  let bandPath = '';
  if (bandPts.length === points.length) {
    const top = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(band(p).high)}`).join(' ');
    const bottom = [...points].reverse().map((p, i) => `L${x(points.length - 1 - i).toFixed(1)},${y(band(p).low)}`).join(' ');
    bandPath = `<path d="${top} ${bottom} Z" fill="var(--accent)" opacity=".13"/>`;
  }
  const grid = [0, 10, 20, 30, 39].map(v => `<line x1="${pad.l}" x2="${width - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)" stroke-dasharray="3 4"/><text x="${pad.l - 6}" y="${y(v) + 3}" text-anchor="end" font-size="9" fill="var(--muted)">${v}</text>`).join('');
  const labels = points.map((p, i) => (i % Math.ceil(points.length / 6) === 0 ? `<text x="${x(i)}" y="${height - 7}" text-anchor="middle" font-size="9.5" fill="var(--muted)">${h(label(p))}</text>` : '')).join('');
  return `<svg class="chart" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img">${grid}${bandPath}<path d="${area}" fill="url(#g1)" opacity=".25"/><defs><linearGradient id="g1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent)"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs><path d="${line}" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linejoin="round"/>${labels}</svg>`;
}
export function lotMap(spaces, { selected = null, compact = false } = {}) {
  // rows follow the indicative surveyed-later layout: B row (y=0), ACC/EV/P31-34 band (y=8/16), C row (y=24), A row (y=40)
  const byCode = new Map(spaces.map(s => [s.code, s]));
  const cell = (code) => {
    const s = byCode.get(code); if (!s) return '<div></div>';
    const cls = ['sp', s.status === 'OUT_OF_SERVICE' ? 'out' : s.status.toLowerCase(), s.vip ? 'vip' : '', s.kind === 'EV' ? 'ev' : '', s.kind === 'ACCESSIBLE' ? 'acc' : '', selected === code ? 'sel' : ''].join(' ');
    const statusLabel = s.status === 'OUT_OF_SERVICE' ? t('Out') : s.status === 'OCCUPIED' ? t('Occupied') : s.status === 'RESERVED' ? t('Booked') : t('Free');
    return `<div class="${cls}" data-space="${h(code)}" title="${h(code)} · ${h(statusLabel)}">
      ${s.vip ? '<span class="vip-tag">VIP</span>' : ''}
      <span class="code">${h(code)}</span><span class="meta">${h(s.kind === 'EV' ? 'EV' : s.kind === 'ACCESSIBLE' ? 'ACC' : statusLabel)}</span></div>`;
  };
  const row = (codes) => codes.map(cell).join('');
  const P = (n) => `P${String(n).padStart(2, '0')}`;
  const A = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(P);
  const B = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20].map(P);
  const C = [21, 22, 23, 24, 25, 26, 27, 28, 29, 30].map(P);
  return `<div class="lot">
    <div class="aisle"></div>
    ${row(B)}
    <div class="aisle"></div>
    <div class="row" style="grid-column:1/-1;gap:7px;align-items:stretch">
      <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px;flex:4">${['ACC01', 'ACC02', 'EV01', 'EV02'].map(cell).join('')}</div>
      <div style="display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:7px;flex:5">${['EV03', 'P31', 'P32', 'P33', 'P34'].map(cell).join('')}</div>
    </div>
    <div class="aisle"></div>
    ${row(C)}
    <div class="aisle"></div>
    ${row(A)}
    ${compact ? '' : ''}
  </div>`;
}
export function legend() {
  return `<div class="legend"><span><i style="background:var(--ok)"></i>${h(t('Free'))}</span><span><i style="background:var(--info)"></i>${h(t('Booked'))}</span><span><i style="background:var(--bad)"></i>${h(t('Occupied'))}</span><span><i style="background:var(--muted)"></i>${h(t('Out of service'))}</span><span><i style="background:var(--vip)"></i>${h(t('VIP'))}</span></div>`;
}

export { KA, pick };
