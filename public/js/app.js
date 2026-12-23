import { state, api, loadMeta, can } from './store.js';
import { userAvatar, html, render, icon, esc, initials, USER_ROLES, toast } from './ui.js';
import { dashboardPage } from './pages/dashboard.js';
import { raidsPage } from './pages/raids.js';
import { raidPage } from './pages/raid.js';
import { charactersPage } from './pages/characters.js';
import { membersPage } from './pages/members.js';
import { memberPage } from './pages/member.js';
import { adminPage } from './pages/admin.js';
import { profilePage } from './pages/profile.js';
import { authPage } from './pages/auth.js';
import { strategiesPage } from './pages/strategies.js';
import { boardPage } from './pages/board.js';
import { bossesPage } from './pages/bosses.js';
import { simsPage } from './pages/sims.js';
import { craftingPage } from './pages/crafting.js';
import { mountBell } from './notifications.js';
import { maybeStartTour } from './tour.js';
import { setupPage } from './pages/setup.js';
import { dkpPage } from './pages/dkp.js';
import { bossesIndexPage, bossPage } from './pages/boss.js';

const routes = [
  [/^\/$/, dashboardPage, 'Dashboard'],
  [/^\/raids$/, raidsPage, 'Raids'],
  [/^\/raids\/(\d+)$/, raidPage, 'Raid'],
  [/^\/characters$/, charactersPage, 'Characters'],
  [/^\/members$/, membersPage, 'Members'],
  [/^\/members\/(\d+)$/, memberPage, 'Member'],
  [/^\/admin(?:\/(\w+))?$/, adminPage, 'Admin'],
  [/^\/profile$/, profilePage, 'Profile'],
  [/^\/strategies$/, strategiesPage, 'Strategy boards'],
  [/^\/strategies\/bosses$/, bossesPage, 'Raid bosses'],
  [/^\/sims$/, simsPage, 'Sims'],
  [/^\/crafting$/, craftingPage, 'Crafting'],
  [/^\/bosses$/, bossesIndexPage, 'Bosses & loot'],
  [/^\/bosses\/(\d+)$/, bossPage, 'Boss'],
  [/^\/live\/([\w]+)$/, boardPage, 'Live board'],
  [/^\/setup$/, setupPage, 'Setup'],
  [/^\/dkp$/, dkpPage, 'DKP'],
];

let cleanup = null;

export function navigate(path, { replace = false } = {}) {
  if (replace) history.replaceState({}, '', path); else history.pushState({}, '', path);
  route();
}

function shell() {
  const isPug = state.me?.role === 'pug'; // pugs get a short menu: their raids, bosses, boards, their characters
  const isPending = state.me?.role === 'pending'; // waiting for approval: home and their characters
  syncFavicon();
  const me = state.me;
  const r = USER_ROLES[me.role] || USER_ROLES.member;
  const link = (href, ic, label) => html`<a href="${href}" data-link>${icon(ic)}<span>${label}</span></a>`;
  render(document.getElementById('root'), html`
    <div class="shell">
      <aside class="sidebar">
        <div class="brand"><img src="${state.meta.settings.logo_url || '/img/logo.svg'}" alt="" /><div><div class="name">${state.meta.settings.guild_name}</div><div class="guild">${state.meta.settings.site_tagline ?? 'WoW Forever raids'}</div></div></div>
        <nav class="nav">
          ${isPending ? html`${link('/', 'home', 'Home')}${link('/characters', 'sword', 'My characters')}` : isPug ? html`${link('/raids', 'calendar', 'My raids')}${link('/bosses', 'crown', 'Bosses & loot')}${link('/strategies', 'map', 'Strategy boards')}${link('/characters', 'sword', 'My characters')}` : html`
          ${link('/', 'home', 'Dashboard')}
          ${link('/raids', 'calendar', 'Raids')}
          ${link('/bosses', 'crown', 'Bosses & loot')}
          ${link('/strategies', 'map', 'Strategy boards')}
          ${link('/characters', 'sword', 'Characters')}
          ${link('/crafting', 'flask', 'Crafting')}
          ${link('/dkp', 'crown', 'DKP')}
          ${state.meta.sims_mode !== 'off' ? link('/sims', 'activity', 'Sims') : ''}
          ${state.meta.pending_count ? html`<a href="/members" data-link>${icon('users')}<span>Members</span><span class="badge amber" style="margin-left:auto">${state.meta.pending_count} waiting</span></a>` : link('/members', 'users', 'Members')}
          `}
          ${can('admin') ? html`<div class="section">Guild Admin</div>${state.me.role === 'owner' && state.meta.settings.setup_open ? html`<a href="/setup" data-link>${icon('bolt')}<span>Setup guide</span><span class="badge amber" style="margin-left:auto">to do</span></a>` : ''}${link('/admin', 'settings', 'Settings')}${link('/admin/discord', 'discord', 'Discord')}${link('/admin/specs', 'shield', 'Classes & Specs')}${link('/admin/activity', 'activity', 'Activity log')}` : ''}
        </nav>
        <a class="me" href="/profile" data-link style="text-decoration:none;color:inherit">
          ${userAvatar(me)}
          <div class="who"><b>${me.display_name}</b><span>${me.title ? `${me.title} · ` : ''}${r.label}</span></div>
        </a>
      </aside>
      <div class="main">
        <header class="topbar">
          <button class="btn ghost icon menu-btn" id="menu">${icon('menu')}</button>
          <div class="crumbs" id="crumbs"></div>
          <div class="spacer"></div>
          ${me.role === 'pending' ? html`<span class="badge amber"><span class="dot"></span>Awaiting approval</span>` : ''}
          ${me.role !== 'pending' && me.role !== 'pug' ? html`<div class="bell-slot" id="bell-slot"></div>` : ''}
          <button class="btn ghost sm" id="logout">${icon('logout')}<span>Sign out</span></button>
        </header>
        <main class="view" id="view"></main>
      </div>
    </div>`);
  mountBell(document.getElementById('bell-slot'));
  document.getElementById('menu').onclick = () => document.querySelector('.shell').classList.toggle('nav-open');
  document.getElementById('logout').onclick = async () => {
    await api('/auth/logout', { method: 'POST', body: {} });
    state.me = null;
    navigate('/login');
  };
}

async function route() {
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  const path = location.pathname.replace(/\/+$/, '') || '/';
  if (!state.me) {
    const live = path.match(/^\/live\/(\w+)$/);
    if (live) {
      // Public, read-only-until-approved view for guests
      const root = document.getElementById('root');
      render(root, html`<div class="public-top"><img src="${state.meta.settings.logo_url || '/img/logo.svg'}" alt="" /><b style="font-family:var(--display)">${state.meta.settings.guild_name}</b>
        <span class="spacer" style="flex:1"></span><a class="btn sm" href="/login" data-link>Sign in</a></div><main class="view" id="view" style="max-width:none"></main>`);
      document.title = `Live board · ${state.meta.settings.guild_name}`;
      cleanup = (await boardPage(document.getElementById('view'), live[1])) || null;
      return;
    }
    render(document.getElementById('root'), '');
    // remember where they were going (e.g. the Discord "Add a character" button) and return after sign-in
    if (!['/', '/login', '/register'].includes(path) && !path.startsWith('/invite/')) {
      try { sessionStorage.setItem('rf-next', location.pathname + location.search); } catch { /* */ }
    }
    const inv = path.match(/^\/invite\/([A-Za-z0-9]+)$/);
    if (inv) return authPage(document.getElementById('root'), 'register', inv[1]);
    return authPage(document.getElementById('root'), path === '/register' ? 'register' : 'login');
  }
  if (path.startsWith('/invite/')) { toast("You're already signed in."); return navigate('/', { replace: true }); }
  let next = null; try { next = sessionStorage.getItem('rf-next'); sessionStorage.removeItem('rf-next'); } catch { /* */ }
  if (next && next.startsWith('/') && !next.startsWith('//') && next !== location.pathname + location.search) return navigate(next, { replace: true });
  // the owner lands on the setup guide once per visit until it's done or hidden
  if (path === '/' && state.me.role === 'owner' && state.meta.settings.setup_open) {
    let seen = false; try { seen = sessionStorage.getItem('rf-setup-seen') === '1'; sessionStorage.setItem('rf-setup-seen', '1'); } catch { /* */ }
    if (!seen) return navigate('/setup', { replace: true });
  }
  if (path === '/login' || path === '/register') return navigate('/', { replace: true });
  // pugs: only their raids, bosses, boards, their characters and profile
  if (state.me.role === 'pending' && !/^\/(characters|profile)?$/.test(path)) return navigate('/', { replace: true });
  if (state.me.role === 'pug' && !/^\/(raids(\/\d+)?|bosses(\/\d+)?|strategies(\/bosses)?|live\/\w+|characters|profile)$/.test(path)) return navigate('/raids', { replace: true });
  if (!document.querySelector('.shell')) shell();
  document.querySelector('.shell').classList.remove('nav-open');

  const view = document.getElementById('view');
  for (const [re, page, title] of routes) {
    const m = path.match(re);
    if (!m) continue;
    document.querySelectorAll('.nav a').forEach((a) => {
      const href = a.getAttribute('href');
      a.classList.toggle('active', href === path || (href !== '/' && path.startsWith(href) && !(href === '/admin' && path !== '/admin')));
    });
    document.getElementById('crumbs').textContent = `${state.meta.settings.guild_name} / ${title}`;
    document.title = `${title} · ${state.meta.settings.guild_name}`;
    render(view, '<div class="loading"><div class="spinner"></div></div>');
    window.scrollTo(0, 0);
    try { cleanup = (await page(view, ...m.slice(1))) || null; maybeStartTour(); }
    catch (e) {
      console.error(e);
      render(view, html`<div class="card empty">${icon('alert')}<h3>Something went wrong</h3><p>${e.message}</p><a class="btn" href="/" data-link>Back to dashboard</a></div>`);
    }
    return;
  }
  render(view, html`<div class="card empty">${icon('map')}<h3>Page not found</h3><a class="btn" href="/" data-link>Back to dashboard</a></div>`);
}

// Intercept internal links
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || a.target === '_blank') return;
  e.preventDefault();
  navigate(a.getAttribute('href'));
});
window.addEventListener('popstate', route);
window.addEventListener('rf:logout', () => { toast('Your session ended, please sign in again.', 'err'); navigate('/login'); });
export async function refreshMeta() { await loadMeta(); }
function syncFavicon() {
  const el = document.querySelector('link[rel=icon]');
  const url = state.meta?.settings?.icon_url || state.meta?.settings?.logo_url || '/img/logo.svg';
  if (el && el.getAttribute('href') !== url) { el.setAttribute('href', url); el.removeAttribute('type'); }
}
export function rerenderShell() { syncFavicon(); shell(); route(); }

(async function boot() {
  render(document.getElementById('root'), '<div class="loading"><div class="spinner"></div></div>');
  try { await loadMeta(); }
  catch (e) { render(document.getElementById('root'), `<div class="loading">Cannot reach the server: ${esc(e.message)}</div>`); return; }
  route();
})();
