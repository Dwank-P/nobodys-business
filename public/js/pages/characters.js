import { state, api, can } from '../store.js';
import { html, render, icon, roleIcon, ROLE_META, toast, confirmDialog, busy, relTime } from '../ui.js';
import { characterModal, classColor, portrait, gearScoreSlot } from '../components.js';
import { simPathFor } from './sims.js';

export async function charactersPage(view) {
  let scope = new URLSearchParams(location.search).get('scope') || 'mine';
  let autoAdd = new URLSearchParams(location.search).get('add') === '1';
  let filters = { q: '', cls: new Set(), role: '', pugs: false };
  let chars = [];
  let users = null;

  async function load() {
    chars = await api(`/characters?scope=${scope}`);
    if (can('raid_leader') && !users) users = await api('/users');
  }

  function filtered() {
    const q = filters.q.toLowerCase();
    return chars.filter((c) => (scope !== 'all' || filters.pugs || !c.is_pug) && (!q || c.full_name.toLowerCase().includes(q) || (c.owner_name || '').toLowerCase().includes(q) || (c.guild || '').toLowerCase().includes(q))
      && (!filters.cls.size || filters.cls.has(c.class_id))
      && (!filters.role || c.main_role === filters.role || c.off_role === filters.role));
  }

  function draw() {
    const list = filtered();
    render(view, html`
      <div class="page-head">
        <div><h1>${scope === 'mine' ? 'My characters' : 'Guild roster'}</h1>
          <div class="sub">${scope === 'mine' ? 'Your characters, specs and armory links.' : `${chars.filter((c) => !c.is_pug).length} characters across the guild.`}</div></div>
        <div class="actions">
          <div class="btn-group"><button class="btn sm ${scope === 'mine' ? 'on' : ''}" data-scope="mine">Mine</button><button class="btn sm ${scope === 'all' ? 'on' : ''}" data-scope="all">Whole guild</button></div>
          <button class="btn primary" id="add">${icon('plus')}Add character</button>
        </div>
      </div>
      ${scope === 'all' ? html`<div class="card card-b stack" style="margin-bottom:18px;gap:12px">
        <div class="row wrap"><div class="search" style="flex:1;min-width:220px">${icon('search')}<input id="q" placeholder="Search by name, player or guild" value="${filters.q}" /></div>
          <div class="btn-group">${[['', 'All roles'], ...Object.entries(ROLE_META).map(([k, v]) => [k, v.plural])].map(([k, l]) => html`<button class="btn sm ${filters.role === k ? 'on' : ''}" data-role="${k}">${k ? roleIcon(k) : ''}${l}</button>`)}</div></div>
        <div class="chips">${state.meta.classes.map((c) => html`<span class="chip ${filters.cls.has(c.id) ? 'on' : ''}" data-cls="${c.id}"><span class="cls-dot" style="background:${c.color}"></span>${c.name}</span>`)}${chars.some((c) => c.is_pug) ? html`<span class="chip ${filters.pugs ? 'on' : ''}" id="pugs" title="Characters added to raids from the armory">Show pugs (${chars.filter((c) => c.is_pug).length})</span>` : ''}</div>
      </div>` : ''}
      ${!list.length ? html`<div class="card empty">${icon('sword')}<h3>${chars.length ? 'No characters match' : 'No characters yet'}</h3><p class="muted">${scope === 'mine' ? 'Add your main and alts so you can sign up for raids.' : ''}</p></div>`
        : scope === 'all' ? tableView(list) : html`<div class="char-grid">${list.map(card)}</div>`}`);

    view.querySelectorAll('[data-scope]').forEach((b) => b.onclick = async () => { scope = b.dataset.scope; history.replaceState({}, '', `/characters?scope=${scope}`); await load(); draw(); });
    view.querySelector('#add')?.addEventListener('click', () => characterModal({ users: scope === 'all' ? users : null, onSaved: async () => { await load(); draw(); } }));
    // ?add=1 (the Discord "Add a character" button) opens the add window straight away
    if (autoAdd && view.querySelector('#add')) { autoAdd = false; history.replaceState({}, '', '/characters'); view.querySelector('#add').click(); }
    const q = view.querySelector('#q');
    q?.addEventListener('input', () => { filters.q = q.value; const pos = q.selectionStart; draw(); const n = view.querySelector('#q'); n.focus(); n.setSelectionRange(pos, pos); });
    view.querySelectorAll('[data-role]').forEach((b) => b.onclick = () => { filters.role = b.dataset.role; draw(); });
    view.querySelector('#pugs')?.addEventListener('click', () => { filters.pugs = !filters.pugs; draw(); });
    view.querySelectorAll('[data-cls]').forEach((b) => b.onclick = () => { const id = Number(b.dataset.cls); filters.cls.has(id) ? filters.cls.delete(id) : filters.cls.add(id); draw(); });
    bindActions();
  }

  function card(c) {
    const cc = classColor(c);
    return html`<div class="card char-card" style="--cc:${cc}">
      <div class="head">${portrait(c)}
        <div style="flex:1;min-width:0"><div class="nm-row"><span class="nm ellipsis">${c.full_name} ${c.is_main ? html`<span class="main-star" title="Main">★</span>` : ''}</span>${gearScoreSlot(c.id)}</div>
          <div class="small muted">${c.level ? `Level ${c.level} ` : ''}${c.race || ''} ${c.class_name || 'No class set'}</div></div></div>
      <div class="kv">
        <span>Main spec</span><span class="row" style="gap:6px">${c.main_role ? roleIcon(c.main_role) : ''}${c.main_spec_name || html`<span class="dim">Not set</span>`}</span>
        <span>Off spec</span><span class="row" style="gap:6px">${c.off_role ? roleIcon(c.off_role) : ''}${c.off_spec_name || html`<span class="dim">None</span>`}</span>
        ${c.guild ? html`<span>Guild</span><span>&lt;${c.guild}&gt;</span>` : ''}
        ${c.item_level ? html`<span>Item level</span><span>${c.item_level}</span>` : ''}
        <span>Region</span><span>${c.region.toUpperCase()}</span>
        ${c.armory_spec ? html`<span>Armory spec</span><span>${c.armory_spec}</span>` : ''}
        ${c.notes ? html`<span>Notes</span><span>${c.notes}</span>` : ''}
      </div>
      ${c.sync_error ? html`<div class="small" style="color:var(--amber)">${icon('alert', 'role-ic')} ${c.sync_error}</div>` : c.last_synced ? html`<div class="small dim">Synced ${relTime(c.last_synced)}</div>` : ''}
      <div class="foot">
        <a class="btn sm" href="${c.armory_url}" target="_blank" rel="noopener">${icon('external')}Armory</a>
        ${state.meta.sims_mode !== 'off' && simPathFor(c.class_name, c.main_spec_name) ? html`<a class="btn sm" href="/sims?spec=${simPathFor(c.class_name, c.main_spec_name)}${state.meta.armory_enabled ? `&char=${c.id}` : ''}" data-link title="${state.meta.armory_enabled ? 'Open the sim with this character’s armory gear' : ''}">${icon('activity')}Sim</a>` : ''}
        ${state.meta.armory_enabled ? html`<button class="btn sm" data-sync="${c.id}">${icon('refresh')}Sync</button>` : ''}
        <button class="btn sm" data-edit="${c.id}">${icon('edit')}Edit</button>
        <button class="btn sm ghost icon right" data-del="${c.id}" title="Remove">${icon('trash')}</button>
      </div></div>`;
  }

  function tableView(list) {
    const mineOrLead = (c) => c.user_id === state.me.id || can('raid_leader');
    return html`<div class="card table-wrap"><table class="table">
      <thead><tr><th>Character</th><th>Class</th><th>Main spec</th><th>Off spec</th><th>Level</th><th>Player</th><th></th></tr></thead>
      <tbody>${list.map((c) => html`<tr>
        <td><span class="row" style="gap:10px">${portrait(c, 'width:32px;height:32px;font-size:12px;border-radius:8px')}<b style="color:${classColor(c)}">${c.full_name}</b>${gearScoreSlot(c.id)}${c.is_main ? html`<span class="main-star">★</span>` : ''}</span></td>
        <td><span class="cls" style="color:${classColor(c)}">${c.class_name || '—'}</span></td>
        <td><span class="row" style="gap:6px">${c.main_role ? roleIcon(c.main_role) : ''}${c.main_spec_name || '—'}</span></td>
        <td><span class="row" style="gap:6px">${c.off_role ? roleIcon(c.off_role) : ''}${c.off_spec_name || html`<span class="dim">—</span>`}</span></td>
        <td>${c.level || html`<span class="dim">—</span>`}</td>
        <td>${c.is_pug ? html`<b class="pug-tag">PUG</b>` : c.owner_name || html`<span class="dim">Unclaimed</span>`}${c.owner_discord ? html` <span class="discord small">@${c.owner_discord}</span>` : ''}
          ${!c.user_id ? html` <button class="btn sm" data-claim="${c.id}" title="Make this character yours">${icon('plus')}Claim</button>` : ''}</td>
        <td class="nowrap"><a class="btn sm icon ghost" href="${c.armory_url}" target="_blank" rel="noopener" title="Armory">${icon('external')}</a>
          ${mineOrLead(c) ? html`<button class="btn sm icon ghost" data-edit="${c.id}" title="Edit">${icon('edit')}</button><button class="btn sm icon ghost" data-del="${c.id}" title="Remove">${icon('trash')}</button>` : ''}</td>
      </tr>`)}</tbody></table></div>`;
  }

  function bindActions() {
    view.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => {
      const c = chars.find((x) => x.id === Number(b.dataset.edit));
      characterModal({ char: c, users: can('raid_leader') ? users : null, onSaved: async () => { await load(); draw(); } });
    });
    view.querySelectorAll('[data-sync]').forEach((b) => b.onclick = async () => {
      busy(b);
      try { await api(`/characters/${b.dataset.sync}/sync`, { method: 'POST', body: {} }); toast('Synced from the armory'); }
      catch (e) { toast(e.message, 'err'); }
      await load(); draw();
    });
    view.querySelectorAll('[data-claim]').forEach((b) => b.onclick = async () => {
      const c = chars.find((x) => x.id === Number(b.dataset.claim));
      if (!(await confirmDialog(`Claim ${c.full_name}?`, 'It becomes one of your characters, so you can sign up for raids with it. Only claim characters that are yours.', { ok: 'Claim' }))) return;
      try { await api(`/characters/${c.id}/claim`, { method: 'POST', body: {} }); toast(`${c.full_name} is now yours`); await load(); draw(); }
      catch (e) { toast(e.message, 'err'); }
    });
    view.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
      const c = chars.find((x) => x.id === Number(b.dataset.del));
      if (!(await confirmDialog(`Remove ${c.full_name}?`, 'The character and all its raid signups will be deleted.', { ok: 'Remove' }))) return;
      try { await api(`/characters/${c.id}`, { method: 'DELETE' }); toast('Character removed'); await load(); draw(); }
      catch (e) { toast(e.message, 'err'); }
    });
  }

  await load();
  draw();
}
