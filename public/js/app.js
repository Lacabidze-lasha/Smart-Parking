// App shell: login, sidebar navigation, top bar (language / theme / user) and view dispatch.
import { S, t, h, api, refresh, login, logout, setLang, setTheme, applyTheme, views, toast, pct, now } from './core.js';
import { setRenderCurrent } from './views-main.js';
import './views-main.js';
import './views-admin.js';
import './views-ai.js';

const NAV = [
  { group: 'Parking', items: [['dashboard', 'Overview', '▦'], ['map', 'Lot Map', '◫'], ['reserve', 'Reserve', '＋'], ['reservations', 'My Reservations', '☰'], ['gate', 'Gate & ANPR', '⛩']] },
  { group: 'Intelligence', items: [['events', 'Events', '◈'], ['ai', 'AI Lab', '✦'], ['workflows', 'Workflows', '⇄']] },
  { group: 'Management', items: [['admin', 'Admin', '⚙']] },
];

function icon(name) { return { '▦': '▦', '◫': '◫', '＋': '＋', '☰': '☰', '⛩': '⛩', '◈': '◈', '✦': '✦', '⇄': '⇄', '⚙': '⚙' }[name] || '•'; }

/* -------------------------------------------------------------- login */
function renderLogin() {
  const app = document.getElementById('app');
  const root = document.createElement('div');
  root.className = 'login-wrap';
  root.innerHTML = `
    <div class="login-hero">
      <div>
        <div class="row" style="gap:10px"><div class="logo" style="width:40px;height:40px;border-radius:12px;background:rgba(255,255,255,.16);display:grid;place-items:center;font-weight:800">CU</div>
          <div><b>Caucasus University</b><div class="tiny" style="opacity:.75">${h(t('Parking Management'))}</div></div></div>
        <h1 style="margin-top:34px">${h(t('One campus. 39 spaces. About 1,000 people.'))}</h1>
        <p style="max-width:480px;opacity:.86;margin-top:12px">${h(t('Every bay is allocated by rules: eligibility, compatibility, time windows and a waiting list — not by who arrives first at the barrier.'))}</p>
      </div>
      <div class="kpis">
        <div><b>39</b><span class="tiny">${h(t('39 physical bays'))}</span></div>
        <div><b>4.7%</b><span class="tiny">${h(t('spaces per 100 people'))}</span></div>
        <div><b>7</b><span class="tiny">${h(t('7 AI components'))}</span></div>
      </div>
    </div>
    <div class="login-form">
      <div class="row between"><h1>${h(t('Sign in'))}</h1>
        <div class="row"><button class="btn xs" id="lg-lang">${S.lang === 'ka' ? 'EN' : 'ქარ'}</button><button class="btn xs" id="lg-theme">${S.theme === 'dark' ? '☀' : '☾'}</button></div></div>
      <div class="field"><label>${h(t('Email'))}</label><input class="input" id="lg-email" value="student.nino@cu.edu.ge" autocomplete="username"></div>
      <div class="field"><label>${h(t('Password'))}</label><input class="input" id="lg-pass" type="password" value="demo1234" autocomplete="current-password"></div>
      <button class="btn primary" id="lg-go">${h(t('Sign in'))}</button>
      <div id="lg-err"></div>
      <div class="small muted" style="margin-top:6px">${h(t('Demo accounts'))} · ${h(t('All demo accounts use password'))} <code>demo1234</code></div>
      <div class="accounts" id="lg-accounts"></div>
    </div>`;
  app.replaceChildren(root);
  document.getElementById('lg-lang').onclick = () => { setLang(S.lang === 'ka' ? 'en' : 'ka'); renderLogin(); };
  document.getElementById('lg-theme').onclick = () => { setTheme(S.theme === 'dark' ? 'light' : 'dark'); renderLogin(); };
  api('/api/demo-accounts').then(list => {
    const box = document.getElementById('lg-accounts');
    box.innerHTML = list.map(a => `<button class="btn sm" data-email="${h(a.email)}"><span><b>${h(a.name)}</b><div class="tiny muted">${h(a.role)} · ${h(a.email)}</div></span></button>`).join('');
    box.querySelectorAll('[data-email]').forEach(b => b.onclick = () => { document.getElementById('lg-email').value = b.dataset.email; document.getElementById('lg-pass').value = 'demo1234'; document.getElementById('lg-go').click(); });
  }).catch(() => {});
  document.getElementById('lg-go').onclick = async () => {
    const err = document.getElementById('lg-err');
    err.innerHTML = '';
    try {
      await login(document.getElementById('lg-email').value.trim(), document.getElementById('lg-pass').value);
      S.view = 'dashboard'; location.hash = '#dashboard'; renderShell(true);
    } catch (e) { err.innerHTML = `<div class="msg bad">${h(e.text || e.message)}</div>`; }
  };
  document.getElementById('lg-pass').onkeydown = (e) => { if (e.key === 'Enter') document.getElementById('lg-go').click(); };
}

/* -------------------------------------------------------------- shell */
let shellBuilt = false;
function renderShell(rebuild = false) {
  const app = document.getElementById('app');
  if (rebuild || !shellBuilt || !document.getElementById('shell')) {
    const items = NAV.map(g => `<div class="nav-label">${h(t(g.group))}</div>${g.items.map(([id, label, ico]) => `<button class="nav-item" data-nav="${id}"><span class="ico">${ico}</span><span>${h(t(label))}</span></button>`).join('')}`).join('');
    app.innerHTML = `
      <div class="shell" id="shell">
        <aside class="side">
          <div class="brand"><div class="logo">CU</div><div><b>${h(t('Smart Parking'))}</b><span class="tiny muted">${h(t('Caucasus University · 39-space parking control'))}</span></div></div>
          ${items}
          <div class="side-foot">
            <div class="row between" style="margin-bottom:8px">
              <div class="seg"><button data-lang="en" class="${S.lang === 'en' ? 'active' : ''}">EN</button><button data-lang="ka" class="${S.lang === 'ka' ? 'active' : ''}">ქარ</button></div>
              <button class="btn xs" data-theme-toggle>${S.theme === 'dark' ? '☀' : '☾'}</button>
            </div>
            <div class="row" style="gap:8px;margin-bottom:8px"><span class="badge accent">${h(S.user.role)}</span><span class="demo-tag">${h(t('Demo mode'))}</span></div>
            <div class="small"><b>${h(S.user.name)}</b><div class="tiny muted">${h(S.user.email)}</div></div>
            <button class="btn sm" style="margin-top:8px;width:100%" data-logout>${h(t('Sign out'))}</button>
          </div>
        </aside>
        <div class="main">
          <div class="topbar">
            <div class="title" id="tb-title"></div>
            <div class="grow"></div>
            <span class="badge" id="tb-clock">--:--</span>
            <span class="badge ${S.user.unpaid_balance_tetri > 0 ? 'bad' : 'ok'}" id="tb-unpaid"></span>
          </div>
          <div class="content" id="view"></div>
        </div>
      </div>`;
    shellBuilt = true;
    app.querySelectorAll('[data-nav]').forEach(b => b.onclick = () => { location.hash = '#' + b.dataset.nav; });
    app.querySelectorAll('[data-lang]').forEach(b => b.onclick = () => { setLang(b.dataset.lang); renderShell(true); renderCurrent(); });
    app.querySelector('[data-theme-toggle]').onclick = () => { setTheme(S.theme === 'dark' ? 'light' : 'dark'); renderShell(true); renderCurrent(); };
    app.querySelector('[data-logout]').onclick = logout;
  }
  renderCurrent();
  startClock();
}

function startClock() {
  clearInterval(window.__spClock);
  const tick = () => { const el = document.getElementById('tb-clock'); if (el) el.textContent = new Date(now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); };
  tick(); window.__spClock = setInterval(tick, 1000);
}

function renderCurrent() {
  if (!S.data || !document.getElementById('view')) return;
  const id = S.view;
  const def = views[id] || views.dashboard;
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.nav === (views[id] ? id : 'dashboard')));
  const title = document.getElementById('tb-title'); if (title) title.textContent = def.title();
  const unpaid = document.getElementById('tb-unpaid');
  if (unpaid) { unpaid.className = `badge ${S.user.unpaid_balance_tetri > 0 ? 'bad' : 'ok'}`; unpaid.textContent = S.user.unpaid_balance_tetri > 0 ? `${t('Unpaid balance')}: ${(S.user.unpaid_balance_tetri / 100).toFixed(2)} ₾` : `${t('Available')}: ${S.data.stats.available}/${S.data.stats.total}`; }
  const view = document.getElementById('view');
  try { def.render(view); } catch (e) { console.error(e); view.innerHTML = `<div class="msg bad">${h(t('Something went wrong'))}: ${h(e.message)}</div>`; }
}
setRenderCurrent(renderCurrent);

document.addEventListener('sp:rerender', () => renderCurrent());
document.addEventListener('sp:refresh', async () => { await refresh(); renderCurrent(); });

function setViewFromHash() {
  const id = (location.hash || '#dashboard').slice(1);
  if (!views[id]) { S.view = 'dashboard'; } else S.view = id;
  localStorage.setItem('sp_view', S.view);
  renderCurrent();
}
window.addEventListener('hashchange', () => { if (S.data) setViewFromHash(); });

async function boot() {
  applyTheme();
  if (!S.token) return renderLogin();
  try {
    await refresh();
    const id = (location.hash || '').slice(1);
    S.view = views[id] ? id : (views[S.view] ? S.view : 'dashboard');
    if (!location.hash) location.hash = '#' + S.view;
    renderShell(true);
  } catch (e) {
    S.token = null; localStorage.removeItem('sp_token');
    renderLogin();
  }
}
boot();
