// Sims tab: WoWSims Forever, either built in (runs on this server) or linked to wowsims.com.
import { state, api, can } from '../store.js';
import { html, render, icon, toast } from '../ui.js';
import { classColor } from '../components.js';

// Site class/spec → WoWSims Forever page (/forever/<class>/<spec>/)
const SIM_PATHS = {
  Warrior: { Protection: 'warrior/protection', '*': 'warrior/dps' },
  Paladin: { Holy: 'paladin/holy', Protection: 'paladin/protection', Retribution: 'paladin/retribution' },
  Hunter: { '*': 'hunter/dps' },
  Rogue: { '*': 'rogue/dps' },
  Priest: { Shadow: 'priest/dps', '*': 'priest/healer' },
  Shaman: { Elemental: 'shaman/elemental', Enhancement: 'shaman/enhancement', Restoration: 'shaman/restoration' },
  Mage: { '*': 'mage/dps' },
  Warlock: { '*': 'warlock/dps' },
  Druid: { Balance: 'druid/balance', 'Feral (Bear)': 'druid/feralbear', 'Feral (Cat)': 'druid/feralcat', Restoration: 'druid/restoration' },
};
const SIM_LABELS = {
  'warrior/dps': 'Warrior DPS', 'warrior/protection': 'Protection Warrior', 'paladin/holy': 'Holy Paladin', 'paladin/protection': 'Protection Paladin',
  'paladin/retribution': 'Retribution Paladin', 'hunter/dps': 'Hunter', 'rogue/dps': 'Rogue', 'priest/dps': 'Shadow Priest', 'priest/healer': 'Healing Priest',
  'shaman/elemental': 'Elemental Shaman', 'shaman/enhancement': 'Enhancement Shaman', 'shaman/restoration': 'Restoration Shaman', 'mage/dps': 'Mage',
  'warlock/dps': 'Warlock', 'druid/balance': 'Balance Druid', 'druid/feralbear': 'Feral Druid (Bear)', 'druid/feralcat': 'Feral Druid (Cat)', 'druid/restoration': 'Restoration Druid',
};
const CLASS_OF = (p) => p.split('/')[0];

export function simPathFor(className, specName) {
  const m = SIM_PATHS[className];
  if (!m) return null;
  return m[specName] || m['*'] || null;
}

const simUrl = (p, builtin) => (builtin ? `/forever/${p ? `${p}/` : ''}` : `https://wowsims.com/forever/${p ? `${p}/` : ''}`);

export async function simsPage(view) {
  const qs = new URLSearchParams(location.search);
  let selected = qs.get('spec') && SIM_LABELS[qs.get('spec')] ? qs.get('spec') : null;
  let frameUrl = null; // set when a character's armory gear is loaded
  let loadedChar = null;
  const [status, chars] = await Promise.all([api('/sims/status'), api('/characters').catch(() => [])]);
  let st = status;
  let poll;
  const classes = state.meta.classes;
  const colorOf = (p) => classes.find((c) => c.name.toLowerCase() === CLASS_OF(p))?.color || '#ccc';
  const mine = chars.map((c) => ({ c, p: simPathFor(c.class_name, c.main_spec_name) })).filter((x) => x.p);
  if (!selected && mine.length) selected = (mine.find((x) => x.c.is_main) || mine[0]).p;
  const armoryOn = state.meta.armory_enabled;

  async function loadGear(charId) {
    const m = mine.find((x) => x.c.id === charId) || (await api('/characters?scope=all')).map((c) => ({ c, p: simPathFor(c.class_name, c.main_spec_name) })).find((x) => x.c.id === charId);
    if (!m || !m.p) return toast('That character needs a class and main spec first.', 'err');
    selected = m.p;
    try {
      const r = await api(`/characters/${charId}/sim-link?spec=${encodeURIComponent(m.p)}`);
      loadedChar = m.c;
      const what = r.talents ? `${r.items} items and ${r.talent_points} talent points` : `${r.items} items`;
      if (r.talent_error) toast(`Talents not loaded: ${r.talent_error}`, 'err');
      if (r.builtin) { frameUrl = r.url; draw(); toast(`Loaded ${what} from ${m.c.full_name}'s armory. Click Import in the sim.`); }
      else { window.open(r.url, '_blank', 'noopener'); draw(); }
    } catch (e) { toast(e.message, 'err'); frameUrl = null; draw(); }
  }

  function draw() {
    const builtin = st.mode === 'builtin';
    const ready = builtin && st.state === 'running';
    const picker = html`<div class="sim-picker">
      ${mine.length ? html`<div class="row wrap" style="gap:6px"><span class="small dim">${armoryOn ? 'Load your gear and talents from the armory:' : 'Your characters:'}</span>
        ${mine.map(({ c, p }) => html`<button class="chip ${loadedChar?.id === c.id ? 'on' : ''}" ${armoryOn ? html`data-char="${c.id}"` : html`data-spec="${p}"`} style="border-color:${classColor(c)}66" title="${armoryOn ? 'Opens the sim with this character’s current armory gear' : ''}"><span class="cls-dot" style="background:${classColor(c)}"></span>${c.full_name}${armoryOn ? html` ${icon('download', 'role-ic')}` : ''}</button>`)}</div>` : ''}
      <div class="row wrap" style="gap:6px">${Object.keys(SIM_LABELS).map((p) => html`<button class="chip ${selected === p ? 'on' : ''}" data-spec="${p}"><span class="cls-dot" style="background:${colorOf(p)}"></span>${SIM_LABELS[p]}</button>`)}</div>
    </div>`;
    const credit = html`<div class="small dim">Powered by <a href="https://wowsims.com/forever" target="_blank" rel="noopener">WoWSims Forever</a> (MIT licence). Bugs in sim results belong on <a href="https://github.com/wowsims/forever" target="_blank" rel="noopener">their GitHub</a>.</div>`;

    if (st.mode === 'off') {
      render(view, html`<div class="card empty">${icon('activity')}<h3>Sims are turned off</h3><p class="muted">${can('admin') ? html`Turn them on in <a href="/admin" data-link>Admin → Settings</a>.` : 'An admin can turn them on.'}</p></div>`);
      return;
    }
    render(view, html`
      <div class="page-head">
        <div><h1>Sims</h1><div class="sub">${builtin ? 'WoWSims Forever, running on the guild server.' : 'WoWSims Forever opens on wowsims.com.'} Pick a spec to start.</div></div>
        <div class="actions">
          ${builtin && st.version ? html`<span class="badge">${st.version}</span>` : ''}
          ${selected ? html`<a class="btn" href="${simUrl(selected, ready)}" target="_blank" rel="noopener">${icon('external')}Open in new tab</a>` : ''}
        </div>
      </div>
      <div class="card card-b stack" style="gap:10px;margin-bottom:14px">${picker}${credit}</div>
      ${builtin && !ready ? html`<div class="card empty">${st.state === 'error' ? icon('alert') : html`<div class="spinner" style="margin:0 auto 12px"></div>`}
          <h3>${st.state === 'downloading' ? 'Downloading the latest sim…' : st.state === 'error' ? 'The sim could not start' : 'Starting the sim…'}</h3>
          <p class="muted">${st.state === 'error' ? html`${st.error || ''} You can still use <a href="${simUrl(selected, false)}" target="_blank" rel="noopener">wowsims.com</a>.` : 'This takes a minute the first time.'}</p></div>`
        : builtin ? (selected ? html`<iframe class="sim-frame" src="${frameUrl || simUrl(selected, true)}" title="WoWSims Forever"></iframe>`
          : html`<div class="card empty">${icon('activity')}<h3>Pick a spec above</h3></div>`)
          : html`<div class="card card-b"><div class="muted">Each spec opens in a new tab on wowsims.com.</div>
              ${selected ? html`<a class="btn primary mt" href="${simUrl(selected, false)}" target="_blank" rel="noopener">${icon('external')}Open ${SIM_LABELS[selected]} sim</a>` : ''}</div>`}`);

    view.querySelectorAll('[data-char]').forEach((b) => b.onclick = () => loadGear(Number(b.dataset.char)));
    view.querySelectorAll('[data-spec]').forEach((b) => b.onclick = () => {
      selected = b.dataset.spec; frameUrl = null; loadedChar = null;
      history.replaceState({}, '', `/sims?spec=${selected}`);
      if (!builtin) window.open(simUrl(selected, false), '_blank', 'noopener');
      draw();
    });
  }
  draw();
  if (qs.get('char') && armoryOn) loadGear(Number(qs.get('char')));
  // While the built-in sim downloads/starts, refresh its status
  poll = setInterval(async () => {
    if (!view.isConnected) return clearInterval(poll);
    if (st.mode !== 'builtin' || st.state === 'running') return;
    const n = await api('/sims/status').catch(() => null);
    if (n && (n.state !== st.state || n.mode !== st.mode)) { st = n; draw(); }
  }, 4000);
  return () => clearInterval(poll);
}
