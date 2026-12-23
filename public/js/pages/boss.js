// Boss overview and boss pages: map, officer notes, personal notes, loot with BiS ranks per spec.
import { state, api, can, classById } from '../store.js';
import { html, raw, render, icon, esc, toast, confirmDialog, busy, relTime, roleIcon, modal, itemLink } from '../ui.js';
import { newBoardModal } from './strategies.js';

// Classic spec icons (Wowhead's image host). Falls back to a class-coloured initial if an icon fails to load.
const SPEC_ICONS = {
  'Warrior|Protection': 'ability_warrior_defensivestance', 'Warrior|Arms': 'ability_warrior_savageblow', 'Warrior|Fury': 'ability_warrior_innerrage',
  'Paladin|Holy': 'spell_holy_holybolt', 'Paladin|Protection': 'spell_holy_devotionaura', 'Paladin|Retribution': 'spell_holy_auraoflight',
  'Hunter|Beast Mastery': 'ability_hunter_beasttaming', 'Hunter|Marksmanship': 'ability_marksmanship', 'Hunter|Survival': 'ability_hunter_swiftstrike',
  'Rogue|Assassination': 'ability_rogue_eviscerate', 'Rogue|Combat': 'ability_backstab', 'Rogue|Subtlety': 'ability_stealth',
  'Priest|Discipline': 'spell_holy_wordfortitude', 'Priest|Holy': 'spell_holy_guardianspirit', 'Priest|Shadow': 'spell_shadow_shadowwordpain',
  'Shaman|Elemental': 'spell_nature_lightning', 'Shaman|Enhancement': 'spell_nature_lightningshield', 'Shaman|Restoration': 'spell_nature_magicimmunity',
  'Mage|Arcane': 'spell_holy_magicalsentry', 'Mage|Fire': 'spell_fire_firebolt02', 'Mage|Frost': 'spell_frost_frostbolt02',
  'Warlock|Affliction': 'spell_shadow_deathcoil', 'Warlock|Demonology': 'spell_shadow_metamorphosis', 'Warlock|Destruction': 'spell_shadow_rainoffire',
  'Druid|Balance': 'spell_nature_starfall', 'Druid|Feral (Bear)': 'ability_racial_bearform', 'Druid|Feral (Cat)': 'ability_druid_catform', 'Druid|Restoration': 'spell_nature_healingtouch',
};
// the note sections fold away; each remembers whether it was left open
const accOpen = (k) => { try { return localStorage.getItem(`rf-acc-${k}`) === '1'; } catch { return false; } };
const ICON_URL = (name, size = 'medium') => `https://wow.zamimg.com/images/wow/icons/${size}/${name}.jpg`;
const QUALITY = ['#9d9d9d', '#ffffff', '#1eff00', '#0070dd', '#a335ee', '#ff8000', '#e6cc80', '#00ccff'];
const ITEM_TYPE = ['', 'Head', 'Neck', 'Shoulder', 'Back', 'Chest', 'Wrist', 'Hands', 'Waist', 'Legs', 'Feet', 'Finger', 'Trinket', 'Weapon', 'Ranged'];
const rankClass = (r) => (r === 1 ? 't1' : r <= 3 ? 't2' : r <= 6 ? 't3' : 't4');

export function specIcon(className, specName, color, extra = '') {
  const ic = SPEC_ICONS[`${className}|${specName}`];
  const fallback = `<span class="spec-fallback" style="background:${esc(color)}">${esc((specName || '?')[0])}</span>`;
  return html`<span class="spec-ic" style="--cc:${color}" title="${specName} ${className}${extra ? ` · ${extra}` : ''}">${ic ? html`<img src="${ICON_URL(ic, 'small')}" alt="" loading="lazy" onerror="this.outerHTML=this.dataset.fb" data-fb="${fallback}" />`   : raw(fallback)}</span>`;
}

function bisBadges(item, mySpecIds) {
  if (!item.bis?.length) return html`<span class="dim small">—</span>`;
  return html`<div class="bis-badges">${item.bis.map((b) => html`<span class="bis-badge ${rankClass(b.tier)} ${mySpecIds.has(b.spec_id) ? 'mine' : ''}" title="${b.spec_name} ${b.class_name}: ${b.label || `Rank ${b.tier}`}">
    ${specIcon(b.class_name, b.spec_name, b.class_color)}<b>${b.tier}</b></span>`)}</div>`;
}

// ---------------- Overview ----------------
export async function bossesIndexPage(view) {
  const bosses = await api('/bosses-overview');
  const insts = state.meta.instances;
  render(view, html`
    <div class="page-head">
      <div><h1>Bosses & loot</h1><div class="sub">Strategy notes, your own notes, and every drop with who it's best in slot for.</div></div>
      ${can('raid_leader') ? html`<div class="actions"><a class="btn" href="/strategies/bosses" data-link>${icon('edit')}Manage bosses & maps</a></div>` : ''}
    </div>
    ${insts.map((inst) => {
      const list = bosses.filter((b) => b.instance_id === inst.id);
      if (!list.length) return '';
      return html`<h3 class="muted" style="font-family:var(--font);font-size:12px;letter-spacing:.12em;text-transform:uppercase;margin:18px 0 10px">${inst.name} · ${inst.size}-man</h3>
        <div class="boss-grid">${list.map((b, i) => html`<a class="boss-tile boss-link" href="/bosses/${b.id}" data-link>
          <div class="boss-img">${b.backdrop_url ? html`<img src="${b.backdrop_url}" alt="" loading="lazy" />` : html`<div class="boss-noimg">${icon('crown')}</div>`}</div>
          <div class="row" style="gap:6px;padding:8px 4px 4px"><span class="boss-num">${i + 1}</span><b class="ellipsis">${b.name}</b></div>
          <div class="row small dim" style="gap:10px;padding:0 4px 4px">
            <span>${b.loot_count ? `${b.loot_count} drops` : 'No loot data'}</span>
            ${b.note_count ? html`<span>${icon('edit', 'role-ic')}${b.note_count} note${b.note_count === 1 ? '' : 's'}</span>` : ''}
            ${b.my_note ? html`<span class="gold-text">${icon('star', 'role-ic')}My note</span>` : ''}
          </div></a>`)}</div>`;
    })}`);
}

// ---------------- Boss page ----------------
// opts.raid: shown inside a raid's "Raid night" tab: loot is matched to the raid's players instead of yours,
// leaders can sim an item for the raid, and the previous/next buttons call opts.onBoss instead of navigating.
export async function bossPage(view, id, opts = {}) {
  const inRaid = opts.raid || null;
  let source = localStorage.getItem('rf-bis-source') || '';
  const detail = () => api(`/bosses/${id}/detail${source ? `?source=${source}` : ''}`);
  let d = await detail();
  let mySpecIds;
  if (inRaid) {
    const pool = inRaid.signups.filter((s) => s.status !== 'absent');
    const ros = pool.filter((s) => s.roster_state === 'roster');
    mySpecIds = new Set((ros.length ? ros : pool).map((s) => s.spec_id).filter(Boolean));
  } else {
    const myChars = await api('/characters').catch(() => []);
    mySpecIds = new Set(myChars.flatMap((c) => [c.main_spec_id, c.off_spec_id]).filter(Boolean));
  }
  const canSim = !!(inRaid && inRaid.can_manage && state.meta.sims_mode === 'builtin');
  let filter = localStorage.getItem(inRaid ? 'rf-loot-filter-raid' : 'rf-loot-filter') || (inRaid ? 'mine' : 'all');
  let noteTimer = null;

  // raid night on a soft reserve raid: who reserved each item. A tier piece reserve counts for its token too.
  const srList = inRaid?.loot?.mode === 'softres' ? inRaid.loot.reserves : null;
  const reservedFor = (it) => (srList ? srList.filter((x) => x.item_id === it.id || (it.token && x.token_id === it.id)) : []);
  const srLine = (it) => {
    const who = reservedFor(it);
    if (!srList) return '';
    if (!who.length) return '';
    return html`<div class="sr-under"><span class="sr-tag">SR</span>${who.map((w) => html`<span class="sr-who-name" style="color:${classById(w.class_id)?.color || 'inherit'}">${w.full_name}</span>${w.item_id !== it.id ? html`<span class="dim"> (${itemLink(w.item_id, w.item_name, w.quality)})</span>` : ''}`).reduce((a, x, i) => (i ? [...a, ', ', x] : [x]), [])}</div>`;
  };

  function lootRows() {
    let items = d.loot;
    // soft reserved items always show in the raid's view, whatever the filter
    if (filter === 'mine') items = items.filter((i) => i.bis?.some((b) => mySpecIds.has(b.spec_id)) || reservedFor(i).length);
    if (filter === 'bis') items = items.filter((i) => i.bis?.length);
    return items;
  }

  function draw() {
    const idx = d.siblings.findIndex((s) => s.id === d.id);
    const prev = d.siblings[idx - 1]; const next = d.siblings[idx + 1];
    const items = lootRows();
    render(view, html`
      <div class="boss-hero ${inRaid ? 'compact' : ''}" style="${d.backdrop_url ? `--bg:url('${d.backdrop_url}')` : ''}">
        <div class="inner">
          <div class="small" style="color:rgba(255,255,255,.75);letter-spacing:.12em;text-transform:uppercase;font-weight:600">${inRaid ? html`${d.instance_name} · boss ${idx + 1} of ${d.siblings.length}` : html`<a href="/bosses" data-link style="color:inherit">Bosses</a> / ${d.instance_name}`}</div>
          <h1 style="margin-top:6px">${d.name}</h1>
          <div class="row wrap" style="margin-top:12px;gap:8px">
            ${prev ? (inRaid ? html`<button class="btn sm" data-boss="${prev.id}">← ${prev.name}</button>` : html`<a class="btn sm" href="/bosses/${prev.id}" data-link>← ${prev.name}</a>`) : ''}
            ${next ? (inRaid ? html`<button class="btn sm" data-boss="${next.id}">${next.name} →</button>` : html`<a class="btn sm" href="/bosses/${next.id}" data-link>${next.name} →</a>`) : ''}
            <span style="flex:1"></span>
            ${can('member') ? html`<button class="btn sm primary" id="plan">${icon('pen')}Plan on map</button>` : ''}
            <a class="btn sm" href="/strategies?instance=${d.instance_id}" data-link>${icon('map')}Saved strategies</a>
          </div>
        </div>
      </div>

      <div class="grid" style="grid-template-columns:minmax(0,1.5fr) minmax(300px,1fr);align-items:start" id="bossgrid">
        <div class="stack" style="gap:18px">
          <details class="card acc" data-acc="mine" ${accOpen('mine') ? 'open' : ''}>
            <summary class="card-h"><span class="acc-chev">${icon('chevron')}</span><h3 class="grow">My notes</h3><span class="small dim" id="mynote-status">${d.my_note ? `Saved ${relTime(d.my_note.updated_at)}` : 'Only you can see these'}</span></summary>
            <div class="card-b"><textarea id="mynote" style="min-height:180px" placeholder="Your own reminders for this fight: where to stand, what to watch for, what you want from the loot…" maxlength="8000">${d.my_note?.body || ''}</textarea></div>
          </details>
          <div class="card">
            <div class="card-h"><h3 class="grow">Loot</h3>
              <div class="btn-group" title="Which BiS list to rank by">${[['wowtbc', 'wowtbc.gg'], ['wowhead', 'Wowhead']].map(([k, l]) => html`<button class="btn sm ${d.bis_source === k ? 'on' : ''}" data-source="${k}">${l}</button>`)}</div>
              <div class="btn-group">${[['all', 'All'], ['bis', 'On a BiS list'], ['mine', inRaid ? 'BiS for this raid' : 'BiS for my specs']].map(([k, l]) => html`<button class="btn sm ${filter === k ? 'on' : ''}" data-filter="${k}">${l}</button>`)}</div></div>
            ${!d.data_ready ? html`<div class="card-b small muted">Game data is still downloading. Loot appears within a minute of the site starting.</div>`
              : !d.npc_id ? html`<div class="card-b small muted">This boss isn't linked to the game data, so its loot can't be shown. Bosses added by hand have no loot table.</div>`
              : html`<div class="table-wrap"><table class="table loot-table">
                <thead><tr><th>Item</th><th>Slot</th><th>Ranked for <span class="dim" style="text-transform:none;letter-spacing:0">${d.bis_source === 'wowhead' ? '(1 BiS · 2 alternative · 3 great · 4 good · 5 option)' : '(1 = best in slot, 2 = next best…)'}</span></th>${canSim ? html`<th></th>` : ''}</tr></thead>
                <tbody>${items.length ? items.map((it) => html`<tr>
                  <td><a class="item-link" href="https://www.wowhead.com/forever/item=${it.id}" target="_blank" rel="noopener" style="color:${QUALITY[it.quality ?? 1]}">
                    <span class="item-ic"><img src="${it.icon ? ICON_URL(it.icon) : `/api/item-icon/${it.id}`}" alt="" loading="lazy" onerror="if(!this.dataset.f){this.dataset.f=1;this.src='/api/item-icon/${it.id}'}else{this.remove()}" /></span>${it.name}</a>${it.token ? html` <span class="badge" title="Turns into: ${(it.pieces || []).map((p) => p.name).join(', ')}">Tier token</span>` : it.token_id ? html`<div class="small dim">Drops as ${it.token_name}</div>` : ''}${srLine(it)}</td>
                  <td class="small muted nowrap">${ITEM_TYPE[it.slot_type ?? it.type] || ''}${it.hand_type === 2 ? ' (2H)' : ''}</td>
                  <td>${bisBadges(it, mySpecIds)}</td>
                  ${canSim ? html`<td class="nowrap">${it.bis?.some((b) => mySpecIds.has(b.spec_id)) ? html`<button class="btn sm" data-sim="${it.id}" title="Sim this item for everyone in the raid it's on a BiS list for">${icon('bolt')}Sim for raid</button>` : ''}</td>` : ''}</tr>`)
                  : html`<tr><td colspan="${canSim ? 4 : 3}" class="small muted">${filter === 'mine' ? (inRaid ? 'Nothing here is on a BiS list for the specs in this raid.' : mySpecIds.size ? 'Nothing here is on a BiS list for your specs.' : 'Set main and off specs on your characters to use this filter.') : 'No items match.'}</td></tr>`}</tbody>
              </table></div>
              <div class="card-b small dim" style="border-top:1px solid var(--line-soft)">Drops from the <a href="https://github.com/wowsims/forever" target="_blank" rel="noopener">WoWSims Forever</a> database. ${d.bis_source === 'wowhead'
                ? html`Ranks from <a href="https://www.wowhead.com/forever/guides" target="_blank" rel="noopener">Wowhead</a>'s WoW: Forever BiS guides (their tiers as numbers)`
                : html`Ranks from <a href="https://wowtbc.gg/warcraftforever/bis-list/" target="_blank" rel="noopener">wowtbc.gg</a>'s BiS lists (position in each slot's list; hover a badge for how far behind the best it sims)`}${d.bis_ready ? '' : ' (still downloading)'}. Hover an item for its stats. ${inRaid ? 'Specs in this raid' : 'Your specs'} are outlined in gold.${canSim ? ' Sim for raid runs each player\'s own armory gear and talents with and without the item.' : ''} Both refresh automatically every day.</div>`}
          </div>
        </div>

        <div class="stack" style="gap:18px">
          <details class="card acc" data-acc="officer" ${accOpen('officer') ? 'open' : ''}>
            <summary class="card-h"><span class="acc-chev">${icon('chevron')}</span><h3 class="grow">Officer notes <span class="dim small">${d.notes.length || ''}</span></h3>${d.can_edit_notes ? html`<button class="btn sm" id="addnote">${icon('plus')}Add note</button>` : ''}</summary>
            <div class="card-b stack" style="gap:14px" id="notes">
              ${d.notes.length ? d.notes.map((n) => html`<div class="note ${n.private ? 'private' : ''}" data-note="${n.id}">
                <div class="row" style="gap:8px">${n.title ? html`<b>${n.title}</b>` : ''}
                  ${n.private ? html`<span class="badge amber">${icon('lock', 'role-ic')}Leaders only</span>` : ''}
                  <span class="small dim right">${n.author || ''} · ${relTime(n.updated_at)}</span>
                  ${d.can_edit_notes ? html`<button class="btn sm icon ghost" data-editnote="${n.id}" title="Edit">${icon('edit')}</button><button class="btn sm icon ghost" data-delnote="${n.id}" title="Delete">${icon('trash')}</button>` : ''}
                </div>
                <div class="note-body">${n.body}</div></div>`)
              : html`<div class="small muted">${d.can_edit_notes ? 'No notes yet. Add tactics, positions, assignments or anything the raid should know.' : 'No notes from the raid leaders yet.'}</div>`}
            </div>
          </details>
          ${d.backdrop_url ? html`<div class="card" style="padding:8px"><img src="${d.backdrop_url}" alt="" style="width:100%;border-radius:10px;display:block" /></div>` : ''}
        </div>
      </div>`);

    if (window.innerWidth < 1000) view.querySelector('#bossgrid').style.gridTemplateColumns = '1fr';
    try { window.$WowheadPower?.refreshLinks(); } catch { /* tooltips are optional */ }
    view.querySelector('#plan')?.addEventListener('click', () => newBoardModal({ instance_id: d.instance_id, boss_id: d.id }));
    view.querySelectorAll('[data-source]').forEach((b) => b.onclick = async () => {
      source = b.dataset.source; localStorage.setItem('rf-bis-source', source); d = await detail(); draw();
    });
    view.querySelectorAll('[data-filter]').forEach((b) => b.onclick = () => { filter = b.dataset.filter; localStorage.setItem(inRaid ? 'rf-loot-filter-raid' : 'rf-loot-filter', filter); draw(); });
    view.querySelectorAll('[data-boss]').forEach((b) => b.onclick = () => opts.onBoss?.(Number(b.dataset.boss)));
    view.querySelectorAll('[data-sim]').forEach((b) => b.onclick = () => raidSimModal(inRaid, d.loot.find((i) => i.id === Number(b.dataset.sim))));
    view.querySelectorAll('details.acc').forEach((dt) => dt.addEventListener('toggle', () => { try { localStorage.setItem(`rf-acc-${dt.dataset.acc}`, dt.open ? '1' : '0'); } catch { /* fine */ } }));
    view.querySelector('#addnote')?.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); noteEditor(); });
    view.querySelectorAll('[data-editnote]').forEach((b) => b.onclick = () => noteEditor(d.notes.find((n) => n.id === Number(b.dataset.editnote))));
    view.querySelectorAll('[data-delnote]').forEach((b) => b.onclick = async () => {
      if (!(await confirmDialog('Delete this note?', 'It will be removed for everyone.', { ok: 'Delete' }))) return;
      await api(`/boss-notes/${b.dataset.delnote}`, { method: 'DELETE' }); d = await detail(); draw();
    });
    // Personal note autosaves
    const ta = view.querySelector('#mynote');
    ta.addEventListener('input', () => {
      view.querySelector('#mynote-status').textContent = 'Saving…';
      clearTimeout(noteTimer);
      noteTimer = setTimeout(async () => {
        try { await api(`/bosses/${id}/my-note`, { method: 'PUT', body: { body: ta.value } }); view.querySelector('#mynote-status').textContent = 'Saved'; }
        catch (e) { view.querySelector('#mynote-status').textContent = 'Not saved'; toast(e.message, 'err'); }
      }, 700);
    });
  }

  function noteEditor(note = null) {
    const box = view.querySelector(note ? `[data-note="${note.id}"]` : '#notes');
    const form = document.createElement('div');
    form.className = 'note-editor stack';
    form.style.gap = '10px';
    form.innerHTML = html`<input id="ntitle" placeholder="Title (optional), e.g. Phase 2 positions" maxlength="80" value="${note?.title || ''}" />
      <textarea id="nbody" style="min-height:140px" placeholder="Tactics, assignments, what to watch for…" maxlength="8000">${note?.body || ''}</textarea>
      <div class="row"><label class="check"><input type="checkbox" id="npriv" ${note?.private ? 'checked' : ''} /> ${icon('lock', 'role-ic')} Leaders only (raid leaders, admins, site owner)</label>
        <span style="flex:1"></span><button class="btn sm ghost" id="ncancel">Cancel</button><button class="btn sm primary" id="nsave">Save note</button></div>`.s;
    if (note) box.replaceWith(form); else box.prepend(form);
    form.querySelector('#nbody').focus();
    form.querySelector('#ncancel').onclick = () => draw();
    form.querySelector('#nsave').onclick = async (e) => {
      const body = { title: form.querySelector('#ntitle').value, body: form.querySelector('#nbody').value, private: form.querySelector('#npriv').checked };
      if (!body.body.trim()) return toast('Write something first', 'err');
      busy(e.currentTarget);
      try {
        await api(note ? `/boss-notes/${note.id}` : `/bosses/${id}/notes`, { method: note ? 'PATCH' : 'POST', body });
        d = await detail(); draw(); toast(body.private ? 'Saved (leaders only)' : 'Saved for everyone');
      } catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    };
  }

  draw();
  return () => clearTimeout(noteTimer);
}
export { roleIcon };

// ---------- Raid gear sim ----------
// Sims an item for each player in the raid whose spec has it on a BiS list: their armory gear and talents,
// then the same with the item in, on the site's own sim server.
export async function raidSimModal(raid, item) {
  let job;
  try { job = await api(`/raids/${raid.id}/gearsim`, { method: 'POST', body: { item_id: item.id } }); }
  catch (e) { return toast(e.message, 'err'); }
  const fmt = (n, d = 1) => (n >= 0 ? '+' : '') + n.toFixed(d);
  let timer = null;
  const { el, close } = modal({
    title: `Who does ${item.name} help?`,
    wide: true,
    body: html`<div id="simbody"></div>`,
    footer: html`<span class="small dim grow" id="simstatus"></span><button class="btn" data-close>Close</button>`,
  });
  const body = el.querySelector('#simbody');
  const metric = (r) => (r.role === 'tank' ? 'tps' : 'dps');
  function drawJob() {
    const done = job.results.filter((r) => ['done', 'skipped', 'error'].includes(r.state)).length;
    const rows = [...job.results].sort((a, b) => (b.state === 'done' && !b.already ? (b[`${metric(b)}_pct`] ?? -1e9) : -1e9) - (a.state === 'done' && !a.already ? (a[`${metric(a)}_pct`] ?? -1e9) : -1e9));
    body.innerHTML = (job.results.length ? html`<div class="table-wrap"><table class="table sim-table">
      <thead><tr><th>Player</th><th>BiS rank</th><th>Replaces</th><th class="num">Before</th><th class="num">After</th><th class="num">Upgrade</th></tr></thead>
      <tbody>${rows.map((r) => {
        const m = metric(r); const unit = m === 'tps' ? 'TPS' : 'DPS';
        const gain = r[`${m}_gain`]; const pct = r[`${m}_pct`];
        return html`<tr>
        <td><b style="color:${r.class_color}">${r.name}</b><div class="small dim">${r.spec_name} ${r.class_name}${r.preset && r.preset !== 'default' ? ` · ${r.preset} build` : ''}</div></td>
        <td>${r.bis_rank ? html`<span class="badge">${r.bis_rank === 1 ? 'BiS' : `#${r.bis_rank}`}</span>` : ''}</td>
        ${r.state === 'done' && !r.already ? html`
          <td class="small">${r.replaces ? r.replaces.name : html`<span class="dim">Empty slot</span>`}</td>
          <td class="num">${r.before[m].toFixed(0)} <span class="dim small">${unit}</span>${m === 'tps' ? html`<div class="small dim">${r.before.dps.toFixed(0)} DPS</div>` : ''}</td>
          <td class="num">${r.after[m].toFixed(0)} <span class="dim small">${unit}</span>${m === 'tps' ? html`<div class="small dim">${r.after.dps.toFixed(0)} DPS</div>` : ''}</td>
          <td class="num"><b class="${gain > 0.05 ? 'up' : gain < -0.05 ? 'down' : ''}">${fmt(pct, 2)}%</b><div class="small dim">${fmt(gain)} ${unit}${m === 'tps' ? ` · ${fmt(r.dps_gain)} DPS` : ''}</div></td>`
        : html`<td colspan="4" class="small ${r.state === 'error' ? '' : 'muted'}" style="${r.state === 'error' ? 'color:var(--red)' : ''}">${r.state === 'queued' ? 'Waiting…' : r.state === 'running' ? html`<span class="spinner"></span> Simming…` : r.note || ''}</td>`}
      </tr>`;
      })}</tbody></table></div>`
      : html`<div class="muted">Nobody in this raid has a spec with this item on a BiS list.</div>`).s
      + html`<div class="small dim" style="margin-top:12px">Each player is simmed on their current armory gear and talents, then again with the item in place of what it replaces (for rings, trinkets and one-handers, whichever slot gains more). Both runs use the same random seed, so the difference is the item. Tanks are compared on threat per second. Healers can't be simmed yet: WoWSims Forever only has gear planners for them.</div>`.s;
    el.querySelector('#simstatus').textContent = job.done ? `Done · ${job.results.length} player${job.results.length === 1 ? '' : 's'}` : `Simming ${done} of ${job.results.length}…`;
  }
  drawJob();
  const poll = async () => {
    if (!el.isConnected) return;
    try { job = await api(`/gearsim/${job.id}`); drawJob(); } catch (e) { el.querySelector('#simstatus').textContent = e.message; return; }
    if (!job.done) timer = setTimeout(poll, 800);
  };
  if (!job.done) timer = setTimeout(poll, 600);
  return close;
}
