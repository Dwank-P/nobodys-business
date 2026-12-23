// Site tour: a short, skippable walkthrough for new members, and "what's new" for everyone else.
//
// HOW TO UPDATE THIS WHEN YOU ADD A FEATURE
//   1. Bump TOUR_VERSION by one.
//   2. Add a step for the feature to STEPS with `v` set to the new TOUR_VERSION, placed where it fits in the
//      full tour (new members see every step in order; adding a character comes first, right after the welcome).
//   3. Use `role` if only some members can use it (e.g. 'raid_leader'), and `when` for optional features.
// Every member whose users.tour_seen is below TOUR_VERSION then sees only the steps newer than what they saw,
// once, the next time they open the site. New accounts (tour_seen = 0) get the full tour.
import { state, api, can, classById } from './store.js';
import { html, raw, icon, toast, busy } from './ui.js';
import { navigate, rerenderShell } from './app.js';
import { classOptions, specOptions, portrait, classColor } from './components.js';

export const TOUR_VERSION = 20;

const nav = (href) => `.sidebar .nav a[href="${href}"]`;

// v: the tour version the step was added in. fullOnly: only in the full tour. newOnly: only in "what's new".
const STEPS = [
  { v: 1, fullOnly: true, title: () => `Welcome to ${state.meta.settings.guild_name}`,
    body: 'First, add your character so you can sign up for raids. Then a one-minute look around. Skip any time; you can replay it from your profile.' },
  // only for members with no characters yet: search and add right here in the popup
  { v: 1, fullOnly: true, form: 'addChar', needsNoChars: true, title: 'Add your character',
    body: 'Type your character\'s first name and surname (or pick from the guild list), press Find, then Add. The armory fills in class and spec.' },
  { v: 1, target: nav('/characters'), title: 'Your characters',
    body: 'Add more characters (alts) here: open Characters and press <b>Add character</b>. It also lists the whole guild, and you can <b>Claim</b> any of yours marked Unclaimed.' },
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
  { v: 1, target: nav('/crafting'), title: 'Crafting',
    body: 'Search a recipe to see who in the guild can make it, and send them a crafting request.' },
  { v: 3, target: nav('/dkp'), title: 'DKP',
    body: 'Points for raiding, spent on loot. Standings and history are here (or just your own points, if that\'s how the guild set it up). In game, the companion addon gives points for being on time, bosses and standby, and runs loot auctions with a bid window. You can also type <b>/dkp</b> in Discord.' },
  { v: 4, when: () => state.meta.settings.raid_notify_enabled === '1', target: '.sidebar .me', title: 'Raid notifications',
    body: 'Sign up for a repeating raid and you can ask for a Discord message whenever the next one opens. Manage them on your profile. In Discord, <b>/help</b> lists what the bot can do.' },
  { v: 4, role: 'admin', target: nav('/admin/discord'), title: 'Welcome new members',
    body: 'Under Discord → New members & notifications, the bot can DM people who join the server: your welcome, then their main character, looked up on the armory and linked to them before they ever sign in, and optionally their server nickname set to it.' },
  { v: 5, role: 'owner', target: nav('/admin'), title: 'Backups',
    body: 'The site now backs itself up every day. Guild admin → <b>Backups</b> has the schedule, a Back up now button, downloads and restore. Set <b>BACKUP_PATH</b> in your Docker stack to choose the folder they go to.' },
  { v: 6, target: '.sidebar .me', title: 'Attendance',
    body: 'Raid attendance is tracked now: the raid leader starts the raid in the addon, which notes who is there each minute, and uploads it after. Your profile shows your attendance, lates and no-shows.' },
  { v: 6, role: 'raid_leader', target: nav('/members'), title: 'Attendance for raid leaders',
    body: "Each raid has an <b>Attendance</b> tab (from shortly before it starts) to paste the addon's upload or set people by hand, and Members shows everyone's attendance %, lates, no-shows and bench time." },
  { v: 7, target: nav('/raids'), title: 'Upgrades in loot',
    body: "The addon's loot window now shows how much an item is worth to you from the sims. You see your own upgrades; raid leaders, the loot council and members an admin approves see everyone's. When a raid leader shares the raid in game, your own upgrades come with it." },
  { v: 7, role: 'admin', target: nav('/admin'), title: 'Upgrades & loot council',
    body: "Guild admin → Settings → <b>Upgrades & loot council</b>: choose who sees everyone's sim upgrades, approve extra members, and pick the loot council." },
  { v: 8, role: 'raid_leader', target: nav('/raids'), title: 'Readiness check',
    body: "Each upcoming raid has a <b>Readiness</b> tab: signed-up characters are checked on the armory for empty slots, missing enchants and level. Message a player on Discord with one click, or let the bot do it before the raid (Guild admin → Settings). In the addon, players with problems get a warning on the Roster tab; right-click to whisper them." },
  { v: 9, target: nav('/raids'), title: 'Raid reminders',
    body: "Before a raid you're signed up for, the bot sends you a reminder on Discord with <b>Running late</b> and <b>Can't make it</b> buttons. Each raid sets how long before (raid leaders can change it in the raid's settings)." },
  { v: 10, target: '.sidebar .me', title: 'Raids in your calendar',
    body: "Your profile has a <b>Calendar</b> link: subscribe to it in Google, Apple or Outlook and raids appear in your own calendar, in your time zone. It's off until you turn it on. In game, the addon's Import tab can add upcoming raids to the in-game calendar." },
  { v: 11, role: 'raid_leader', target: nav('/raids'), title: 'Suggest roster',
    body: "On a raid's Roster tab, <b>Suggest roster</b> builds the teams for you: signed-up players first, then by attendance, with people benched recently moving up so the bench rotates. It covers class buffs where it can and shows why each benched player sits out. Nothing changes until you press Use this roster." },
  { v: 12, role: 'raid_leader', target: nav('/members'), title: 'Member history and notes',
    body: "Click a member's name on Members for their page: attendance, points, and a timeline of raids, no-shows, bench, loot and rank changes. Officers can keep private notes there; the member never sees them." },
  { v: 13, target: nav('/raids'), title: 'Loot rules',
    body: "Each raid shows its loot rules: rolls (main spec over off spec), soft reserve then rolls, loot council, or DKP. For soft reserve raids, choose your reserves on the raid page or with the <b>Soft reserve</b> button on the Discord post. In game, the addon gives you a loot window to roll, or to say need or greed for the council." },
  { v: 14, role: 'raid_leader', target: nav('/members'), title: "Members' characters",
    body: "Click a member's name to see their characters (class, spec, level and item level, with armory links) beside their attendance, points and notes. If server nicknames are on (Admin → Discord), the bot now renames people whenever their main changes and when someone already on the site joins, and <b>Rename everyone now</b> brings everyone in line." },
  { v: 15, target: nav('/raids'), title: 'Soft reserve shirts',
    body: "On soft reserve raids, a shirt after each name shows who has picked their reserves: <b style=\"color:var(--green)\">green</b> all done, <b style=\"color:var(--amber)\">yellow</b> part way, <b style=\"color:var(--red)\">red</b> none yet. The raid page lists who still needs to pick, and the bot can DM them a reminder before the raid (Admin → Discord, or each raid's settings)." },
  { v: 16, target: nav('/raids'), title: 'Names open the armory',
    body: "In a raid's roster and signups list, click a character's name to open their armory page in a new tab. Dragging cards around works as before." },
  { v: 17, target: nav('/raids'), title: 'Tier tokens and soft reserves',
    body: "Tier drops as a Corrupted token shared by three classes. When soft reserving, pick either the token or your class's piece, not both; either way you're in the roll when the token drops. The pickers only show tier for your class. On the raid night tab, each item lists who soft reserved it under its name, and tokens list everyone who reserved them or one of their pieces." },
  { v: 18, target: nav('/raids'), title: 'Tidier raid night and reserves',
    body: "On boss pages and the Raid night tab, My notes and Officer notes now fold away: click a heading to open or close it, and it stays how you left it. Choosing soft reserves starts from your class's BiS items, with icons; tick <b>Show all items</b> or search to see the rest." },
  { v: 19, target: nav('/raids'), title: 'Item tooltips everywhere',
    body: "Hover any item name, in soft reserves, the reserve picker, DKP and raid night, to see Wowhead's tooltip. In the reserve picker, clicking a name still ticks it." },
  { v: 20, target: nav('/raids'), title: 'Addon: tier tokens',
    body: "Update the addon (0.4.0 or later) to import raids from now on. When a tier token drops it lists everyone who reserved it or one of its pieces, names the piece in the roll announcement, and its tooltip shows the upgrades from the pieces it turns into. Item tooltips also show who soft reserved an item." },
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
];

let active = null;
let checked = false;

function stepsFor(mode, seen, hasChars) {
  return STEPS.filter((s) => (s.role ? can(s.role) : true) && (s.when ? s.when() : true) && !(s.needsNoChars && hasChars)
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

export async function startTour(mode = 'full') {
  if (active) end(false);
  const seen = state.me?.tour_seen ?? 0;
  let hasChars = true;
  if (mode === 'full') { try { hasChars = (await api('/characters?scope=mine')).length > 0; } catch { /* show the step anyway */ hasChars = false; } }
  if (active) return; // started twice
  let steps = stepsFor(mode, seen, hasChars);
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
    if (e.target.closest?.('input, select, textarea') && e.key !== 'Escape') return; // typing in the add-character form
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
    <p>${raw(s.body)}</p>
    ${s.form === 'addChar' ? addCharForm() : ''}
    <div class="tour-dots">${a.steps.map((_, k) => html`<i class="${k === a.i ? 'on' : k < a.i ? 'done' : ''}"></i>`)}</div>
    <div class="tour-actions">
      ${!last ? html`<button class="btn ghost sm" data-t="skip">Skip tour</button>` : ''}
      <span style="flex:1"></span>
      ${a.i > 0 ? html`<button class="btn sm" data-t="back">Back</button>` : ''}
      ${s.form === 'addChar' ? html`<button class="btn ${a.added?.length ? 'primary' : ''} sm" data-t="next">${a.added?.length ? 'Next' : "I'll do it later"}</button>`
        : html`<button class="btn primary sm" data-t="next">${last ? 'Done' : a.i === 0 ? "Let's go" : 'Next'}</button>`}
    </div>`.s;
  pop.querySelectorAll('[data-t]').forEach((b) => b.onclick = () => {
    const t = b.dataset.t;
    if (t === 'skip') end(true);
    else if (t === 'back') go(-1);
    else if (t === 'next') go(1);
  });
  pop.classList.toggle('wide', s.form === 'addChar');
  if (s.form === 'addChar') bindAddChar(pop, a);
  place();
  if (s.form === 'addChar') pop.querySelector('#tc-q')?.focus({ preventScroll: true });
  else pop.querySelector('[data-t="next"]')?.focus({ preventScroll: true });
}

// ---------- the add-character step ----------
function addCharForm() {
  const added = active?.added || [];
  return html`<div class="tour-form">
    ${added.length ? html`<div class="tour-added">${added.map((c) => html`<div class="row" style="gap:8px">${portrait(c, 'width:26px;height:26px;font-size:11px;border-radius:7px')}
      <span><b style="color:${classColor(c)}">${c.full_name}</b> <span class="small muted">${[c.main_spec_name, c.class_name].filter(Boolean).join(' ')}</span></span>
      <span class="badge green" style="margin-left:auto">${icon('check')}Added</span></div>`)}</div>` : ''}
    <div class="row" style="gap:6px"><input id="tc-q" list="tc-guild" autocomplete="off" placeholder="${added.length ? 'Add another (an alt)?' : 'e.g. Mira Ashford, or an armory link'}" style="flex:1;min-width:0" />
      <button class="btn sm primary" id="tc-find">Find</button></div>
    <datalist id="tc-guild"></datalist>
    <div id="tc-res"></div></div>`;
}
function bindAddChar(pop, a) {
  const q = pop.querySelector('#tc-q'); const res = pop.querySelector('#tc-res'); const find = pop.querySelector('#tc-find');
  // names from the guild's armory roster that nobody owns yet
  api('/guild-roster').then((g) => {
    const dl = pop.querySelector('#tc-guild'); if (!dl) return;
    dl.innerHTML = (g.members || []).filter((m) => !m.on_site).map((m) => html`<option value="${m.name}${m.surname ? ` ${m.surname}` : ''}">${m.class_name || ''} · level ${m.level || '?'}</option>`.s).join('');
  }).catch(() => {});
  const add = async (btn, body) => {
    busy(btn);
    try {
      const c = await api('/characters', { method: 'POST', body: { ...body, is_main: !(a.added || []).length, lookup: true } });
      a.added = [...(a.added || []), c];
      toast(`${c.full_name} added`);
      rerenderShell(); // the page behind the tour shows the new character
      show(); // redraw the step with the added list
    } catch (e) { toast(e.message, 'err'); busy(btn, false); }
  };
  const doFind = async () => {
    const text = q.value.trim();
    if (!text) { q.focus(); return; }
    busy(find);
    try {
      const d = await api(`/armory/lookup?q=${encodeURIComponent(text)}`);
      const owned = d.existing && d.existing.user_id && d.existing.user_id !== state.me.id;
      const mine = d.existing && d.existing.user_id === state.me.id;
      const claim = d.existing && !d.existing.user_id;
      const cc = classById(d.class_id)?.color || '#9aa0b0';
      const card = d.found
        ? html`<div class="lookup-preview">${portrait({ ...d, class_color: cc, full_name: `${d.name} ${d.surname}` })}
            <div style="flex:1;min-width:0"><div style="font-weight:700;color:${cc}">${d.name} ${d.surname}</div>
            <div class="small muted">Level ${d.level ?? '?'} ${d.class_name || ''}${d.spec_name ? ` · ${d.spec_name}` : ''}</div>
            <div class="small dim">${d.guild ? `<${d.guild}>` : 'No guild'}</div></div></div>`
        : html`<div class="lookup-preview"><div style="flex:1"><div style="font-weight:600">${d.name} ${d.surname || ''}</div>
            <div class="small muted">${d.configured === false ? 'Armory lookups are off here: pick the class and spec.' : 'Not found on the armory. Check the spelling, or pick the class and spec to add it anyway.'}</div></div></div>`;
      const pick = !d.found && !owned && !mine && !claim ? html`<div class="row" style="gap:6px;margin-top:8px"><select id="tc-cls" style="flex:1">${classOptions(null)}</select><select id="tc-spec" style="flex:1">${specOptions(null, null)}</select></div>` : '';
      const action = owned ? html`<div class="badge red" style="margin-top:8px">Already claimed by ${d.existing.owner}. Ask an admin if it's yours.</div>`
        : mine ? html`<div class="badge green" style="margin-top:8px">Already yours.</div>`
        : html`<div style="margin-top:8px"><button class="btn primary sm" id="tc-add">${icon('plus')}${claim ? 'Claim it' : (a.added || []).length ? 'Add' : 'Add as my main'}</button>
            ${claim ? html`<span class="small dim" style="margin-left:6px">It's on the site with no owner.</span>` : ''}</div>`;
      res.innerHTML = html`${card}${pick}${action}`.s;
      const cls = res.querySelector('#tc-cls');
      cls?.addEventListener('change', () => { res.querySelector('#tc-spec').innerHTML = specOptions(cls.value, null).s; });
      res.querySelector('#tc-add')?.addEventListener('click', (e) => {
        if (claim) {
          const btn = e.currentTarget; busy(btn);
          return api(`/characters/${d.existing.id}/claim`, { method: 'POST', body: {} })
            .then((c) => { a.added = [...(a.added || []), c]; toast(`${c.full_name} is now yours`); rerenderShell(); show(); })
            .catch((err) => { toast(err.message, 'err'); busy(btn, false); });
        }
        if (!d.found && !cls?.value) { toast('Pick a class', 'err'); return; }
        add(e.currentTarget, { name: d.name, surname: d.surname, region: d.region,
          class_id: d.found ? d.class_id : Number(cls.value), main_spec_id: d.found ? d.spec_id : Number(res.querySelector('#tc-spec').value) || null });
      });
      place();
    } catch (e) { toast(e.message, 'err'); }
    busy(find, false);
  };
  find.onclick = doFind;
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doFind(); } });
  q.addEventListener('change', () => { if (q.value.includes(' ')) doFind(); }); // picked from the guild list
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
