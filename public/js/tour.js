// Site tour: a short, skippable walkthrough for new members, and "what's new" for everyone else.
//
// HOW TO UPDATE THIS WHEN YOU ADD A FEATURE
//   1. Bump TOUR_VERSION by one.
//   2. Add a step for the feature to STEPS with `v` set to the new TOUR_VERSION, placed where it fits in the
//      full tour (new members see every step in order; the "add a character" step always comes last).
//   3. Use `role` if only some members can use it (e.g. 'raid_leader'), and `when` for optional features.
// Every member whose users.tour_seen is below TOUR_VERSION then sees only the steps newer than what they saw,
// once, the next time they open the site. New accounts (tour_seen = 0) get the full tour.
import { state, api, can } from './store.js';
import { html, icon } from './ui.js';
import { navigate } from './app.js';

export const TOUR_VERSION = 2;

const nav = (href) => `.sidebar .nav a[href="${href}"]`;

// v: the tour version the step was added in. fullOnly: only in the full tour. newOnly: only in "what's new".
const STEPS = [
  { v: 1, fullOnly: true, title: () => `Welcome to ${state.meta.settings.guild_name}`,
    body: 'A one-minute look around: where raids are, the tools you can use, and then adding your character so you can sign up. Skip any time; you can replay it from your profile.' },
  { v: 1, target: nav('/'), title: 'Dashboard',
    body: 'Your home page: the next raids, whether you are signed up, and what has changed lately.' },
  { v: 1, target: nav('/raids'), title: 'Raids',
    body: 'Every scheduled raid in a calendar. Open one to sign up with a character and spec, mark yourself tentative or late, and see the roster once leaders fill it. You can also sign up from the raid posts in Discord.' },
  { v: 2, role: 'raid_leader', target: nav('/raids'), title: 'Fill raids with pugs',
    body: 'On a raid\'s Roster tab, "Add a character" now finds anyone on the Forever armory too. Type a first name and surname (or paste an armory link); if they aren\'t on the site, the armory result appears and you can add them straight to the raid. They show a PUG tag, and need no site account.' },
  { v: 1, target: nav('/bosses'), title: 'Bosses & loot',
    body: 'Each raid boss with its loot, who has those items on a best-in-slot list, and notes from the raid leaders, plus your own private notes.' },
  { v: 1, target: nav('/strategies'), title: 'Strategy boards',
    body: 'Live boards for each fight, with player markers and drawings. Leaders move things during the raid and everyone sees it update.' },
  { v: 1, target: nav('/characters'), title: 'Characters',
    body: 'Your characters with their specs and armory links, and the whole guild roster.' },
  { v: 1, target: nav('/crafting'), title: 'Crafting',
    body: 'Search a recipe to see who in the guild can make it, and send them a crafting request.' },
  { v: 1, target: nav('/sims'), when: () => state.meta.sims_mode !== 'off', title: 'Sims',
    body: 'Sim your character\'s armory gear to see what upgrades are worth chasing.' },
  { v: 1, target: nav('/members'), title: 'Members',
    body: 'Everyone in the guild on the site, with their characters and roles.' },
  { v: 1, target: '#bell-slot', title: 'Notifications',
    body: 'Roster changes, raid reminders and crafting requests for you show up here.' },
  { v: 1, fullOnly: true, target: '.sidebar .me', title: 'Your profile',
    body: 'Link Discord, change your picture, connect an AI assistant, and replay this tour.' },
  { v: 2, newOnly: true, target: '.sidebar .me', title: 'A tour of the site',
    body: 'New members now get a quick tour, and you will see a short "what\'s new" like this when features are added. Replay the full tour any time from your profile.' },
  { v: 1, fullOnly: true, final: true, route: '/characters', target: '#add', title: 'Add your character',
    body: 'Last step: add your main (and alts) so you can sign up for raids. Type the name and surname; the armory fills in class and spec.' },
];

let active = null;
let checked = false;

function stepsFor(mode, seen) {
  return STEPS.filter((s) => (s.role ? can(s.role) : true) && (s.when ? s.when() : true)
    && (mode === 'full' ? !s.newOnly && s.v <= TOUR_VERSION : !s.fullOnly && s.v > seen));
}

// Called after each page render: starts the tour once per page load for members who haven't seen the latest one
export function maybeStartTour() {
  const me = state.me;
  if (checked || active || !me || me.role === 'pending') return;
  if ((me.tour_seen ?? 0) >= TOUR_VERSION) { checked = true; return; }
  if (/^\/(setup|live\/)/.test(location.pathname)) return; // let the owner's setup guide / live boards be; ask again on the next page
  checked = true;
  const go = () => {
    if (document.getElementById('modal-root')?.children.length) return setTimeout(go, 1000); // wait for open windows to close
    if ((me.tour_seen ?? 0) === 0) startTour('full'); else startTour('new');
  };
  setTimeout(go, 400);
}

export function startTour(mode = 'full') {
  if (active) end(false);
  const seen = state.me?.tour_seen ?? 0;
  let steps = stepsFor(mode, seen);
  if (!steps.length) { markSeen(); return; }
  if (mode === 'new') {
    steps = [{ title: "What's new", body: `${steps.length === 1 ? 'One new thing' : `${steps.length} new things`} since you last looked. It only takes a few seconds.` }, ...steps];
  }
  const root = document.createElement('div');
  root.className = 'tour';
  root.innerHTML = '<div class="tour-hole"></div><div class="tour-pop" role="dialog" aria-live="polite"></div>';
  document.body.appendChild(root);
  active = { mode, steps, i: 0, root, token: 0 };
  const onKey = (e) => {
    if (e.key === 'Escape') end(true);
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'ArrowLeft') go(-1);
  };
  const onResize = () => place();
  document.addEventListener('keydown', onKey);
  window.addEventListener('resize', onResize);
  active.cleanup = () => { document.removeEventListener('keydown', onKey); window.removeEventListener('resize', onResize); };
  show();
}

function go(d) {
  if (!active) return;
  const n = active.i + d;
  if (n < 0) return;
  if (n >= active.steps.length) return end(true);
  active.i = n;
  show();
}

const narrow = () => window.innerWidth <= 860;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(sel, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const el = document.querySelector(sel);
    if (el && el.getClientRects().length) return el;
    await sleep(100);
  }
  return null;
}

async function show() {
  const a = active;
  const token = ++a.token;
  const s = a.steps[a.i];
  const shell = document.querySelector('.shell');
  shell?.classList.remove('nav-open');
  if (s.route && location.pathname !== s.route) navigate(s.route);
  let el = s.target ? await waitFor(s.target) : null;
  if (!active || token !== a.token) return;
  if (el && narrow() && el.closest('.sidebar')) { shell?.classList.add('nav-open'); await sleep(250); }
  if (el && !el.closest('.sidebar, .topbar')) el.scrollIntoView({ block: 'center', behavior: 'instant' });
  if (!active || token !== a.token) return;
  a.el = el;

  const n = a.steps.length;
  const last = a.i === n - 1;
  const title = typeof s.title === 'function' ? s.title() : s.title;
  const pop = a.root.querySelector('.tour-pop');
  pop.innerHTML = html`
    <div class="tour-meta"><span>${a.mode === 'new' ? "What's new" : 'Tour'} · ${a.i + 1} of ${n}</span>
      <button class="btn ghost icon sm" data-t="skip" title="Close">${icon('x')}</button></div>
    <h3>${title}</h3>
    <p>${s.body}</p>
    <div class="tour-dots">${a.steps.map((_, k) => html`<i class="${k === a.i ? 'on' : k < a.i ? 'done' : ''}"></i>`)}</div>
    <div class="tour-actions">
      ${!last ? html`<button class="btn ghost sm" data-t="skip">Skip tour</button>` : ''}
      <span style="flex:1"></span>
      ${a.i > 0 ? html`<button class="btn sm" data-t="back">Back</button>` : ''}
      ${s.final && el ? html`<button class="btn sm" data-t="next">Finish</button><button class="btn primary sm" data-t="add">${icon('plus')}Add my character</button>`
        : html`<button class="btn primary sm" data-t="next">${last ? 'Done' : a.i === 0 ? "Let's go" : 'Next'}</button>`}
    </div>`.s;
  pop.querySelectorAll('[data-t]').forEach((b) => b.onclick = () => {
    const t = b.dataset.t;
    if (t === 'skip') end(true);
    else if (t === 'back') go(-1);
    else if (t === 'next') go(1);
    else if (t === 'add') { const target = a.el; end(true); target?.click(); }
  });
  place();
  pop.querySelector('[data-t="next"], [data-t="add"]')?.focus({ preventScroll: true });
}

function place() {
  if (!active) return;
  const { root, el } = active;
  const hole = root.querySelector('.tour-hole');
  const pop = root.querySelector('.tour-pop');
  const vw = window.innerWidth; const vh = window.innerHeight;
  const pad = 6;
  const r = el?.isConnected ? el.getBoundingClientRect() : null;
  if (!r) {
    Object.assign(hole.style, { left: `${vw / 2}px`, top: `${vh / 2}px`, width: '0px', height: '0px', opacity: '1' });
    hole.classList.add('none');
    Object.assign(pop.style, { left: `${Math.max(12, (vw - pop.offsetWidth) / 2)}px`, top: `${Math.max(12, (vh - pop.offsetHeight) / 2)}px` });
    return;
  }
  hole.classList.remove('none');
  Object.assign(hole.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
  const pw = pop.offsetWidth; const ph = pop.offsetHeight; const gap = 16;
  let left; let top;
  if (r.right + gap + pw <= vw - 12) { left = r.right + gap; top = r.top + r.height / 2 - ph / 2; } // right
  else if (r.bottom + gap + ph <= vh - 12) { left = r.left + r.width / 2 - pw / 2; top = r.bottom + gap; } // below
  else if (r.top - gap - ph >= 12) { left = r.left + r.width / 2 - pw / 2; top = r.top - gap - ph; } // above
  else { left = (vw - pw) / 2; top = vh - ph - 12; }
  pop.style.left = `${Math.min(Math.max(12, left), vw - pw - 12)}px`;
  pop.style.top = `${Math.min(Math.max(12, top), vh - ph - 12)}px`;
}

function end(mark) {
  if (!active) return;
  active.cleanup?.();
  active.root.remove();
  document.querySelector('.shell')?.classList.remove('nav-open');
  active = null;
  if (mark) markSeen();
}

async function markSeen() {
  if (!state.me || (state.me.tour_seen ?? 0) >= TOUR_VERSION) return;
  state.me.tour_seen = TOUR_VERSION;
  try { await api('/me/tour', { method: 'POST', body: { version: TOUR_VERSION } }); } catch { /* try again next visit */ }
}
