import { state, api, can } from '../store.js';
import { html, render, icon, toast, busy, relTime } from '../ui.js';

// Who can make it? Every guild member's professions and known recipes, read from the armory each day.
export async function craftingPage(view) {
  let q = new URLSearchParams(location.search).get('q') || '';
  let prof = new URLSearchParams(location.search).get('p') || '';
  let st = await api('/tradeskills/status');
  let overview = await api('/tradeskills');
  const classColor = (n) => state.meta.classes.find((c) => c.name === n)?.color || 'inherit';
  let results = null; let timer = null;

  async function runSearch() {
    history.replaceState({}, '', `/crafting${q || prof ? `?${new URLSearchParams({ ...(q ? { q } : {}), ...(prof ? { p: prof } : {}) })}` : ''}`);
    results = q.trim().length >= 2 || prof ? await api(`/tradeskills/search?${new URLSearchParams({ q, p: prof })}`) : null;
    drawResults();
  }

  function drawResults() {
    const box = view.querySelector('#results');
    if (!box) return;
    if (!results) {
      box.innerHTML = html`<div class="grid g-3">${overview.filter((p) => !p.secondary).map((p) => html`<div class="card"><div class="card-h"><h3 class="grow">${p.profession}</h3><span class="small dim">${p.crafters.length}</span></div>
        <div class="card-b stack" style="gap:6px">${p.crafters.slice(0, 12).map((c) => html`<div class="row small" style="gap:8px"><span class="grow" style="color:${classColor(c.class_name)}">${c.name}</span><span class="dim">${c.recipes} recipe${c.recipes === 1 ? "" : "s"}</span><b>${c.skill ?? '?'}</b></div>`)}
          <button class="btn sm ghost" data-prof="${p.profession}">All ${p.profession} recipes →</button></div></div>`)}
        ${overview.filter((p) => p.secondary).length ? html`<div class="card"><div class="card-h"><h3>Secondary skills</h3></div><div class="card-b stack" style="gap:6px">
          ${overview.filter((p) => p.secondary).map((p) => html`<div class="row small" style="gap:8px"><span class="grow">${p.profession}</span><span class="dim">${p.crafters.filter((c) => (c.skill || 0) >= 300).length} at 300 · ${p.crafters.length} total</span>
            <button class="btn sm ghost" data-prof="${p.profession}">Recipes</button></div>`)}</div></div>` : ''}</div>`.s;
    } else if (!results.length) {
      box.innerHTML = html`<div class="card empty">${icon('search')}<h3>Nobody knows that yet</h3><p class="muted">No guild member's armory lists a recipe matching “${q}”. The armory only updates after a character logs out.</p></div>`.s;
    } else {
      box.innerHTML = html`<div class="stack" style="gap:12px">${results.map((r) => html`<div class="card"><div class="card-h">
          <button class="btn sm icon ghost" data-reagents="${r.recipe_id}" title="Show reagents">+</button>
          <h3 class="grow">${r.name}</h3><span class="badge">${r.profession}</span></div>
        <div class="reagents" id="rg-${r.recipe_id}" hidden></div>
        <div class="card-b"><div class="crafters">${r.crafters.map((c) => html`<div class="crafter">
          <span style="color:${classColor(c.class_name)};font-weight:600">${c.name}</span>
          <span class="small dim">${c.skill != null ? `${r.profession} ${c.skill}` : ''}${c.in_guild ? '' : ' · not in guild'}</span>
          ${c.player ? html`<span class="small">${icon('user')}${c.player}${c.discord ? html` <span class="dim">(@${c.discord})</span>` : ''}</span>` : ''}
        </div>`)}</div></div></div>`)}</div>`.s;
    }
    box.querySelectorAll('[data-prof]').forEach((b) => b.onclick = () => { prof = b.dataset.prof; q = ''; draw(); runSearch(); });
    box.querySelectorAll('[data-reagents]').forEach((b) => b.onclick = () => toggleReagents(b));
  }

  function draw() {
    const profs = overview.map((p) => p.profession);
    render(view, html`
      <div class="page-head"><div><h1>Crafting</h1><div class="sub">Who in the guild can make it? Professions and recipes from everyone's armory, updated daily.</div></div>
        <div class="actions">${can('admin') && st.armory_enabled ? html`<button class="btn sm" id="resync">${icon('refresh')}Update now</button>` : ''}</div></div>
      ${!st.armory_enabled ? html`<div class="card card-b small muted" style="margin-bottom:16px">Needs the Blizzard API keys on the server.</div>` : ''}
      <div class="card card-b" style="margin-bottom:18px">
        <div class="row" style="gap:10px;flex-wrap:wrap">
          <input id="q" placeholder="Search recipes: Flask of Supreme Power, Crusader, Arcanite Reaper…" value="${q}" style="flex:1;min-width:240px" autofocus />
          <select id="prof"><option value="">All professions</option>${profs.map((p) => html`<option ${p === prof ? 'selected' : ''}>${p}</option>`)}</select>
        </div>
        <div class="small dim" style="margin-top:8px">${st.checked_at ? `Read ${st.characters} characters ${relTime(st.checked_at)} · ${st.with_professions} with professions` : st.state === 'running' ? 'Reading the armory now…' : 'Not read yet; the first read starts shortly after the site starts.'}
          · Characters appear after they log out, as the armory updates then.</div>
      </div>
      <div id="results"></div>`);
    const qi = view.querySelector('#q');
    qi.oninput = () => { q = qi.value; clearTimeout(timer); timer = setTimeout(runSearch, 250); };
    view.querySelector('#prof').onchange = (e) => { prof = e.target.value; runSearch(); };
    view.querySelector('#resync')?.addEventListener('click', async (e) => {
      busy(e.currentTarget);
      try { await api('/tradeskills/sync', { method: 'POST', body: {} }); toast('Reading everyone\'s professions; this takes a minute or two'); }
      catch (err) { toast(err.message, 'err'); }
      busy(e.currentTarget, false);
    });
    drawResults();
  }
  draw();
  if (q || prof) await runSearch();
}

// Reagents (and what it makes), fetched from Blizzard's recipe data when first opened
const reagentCache = new Map();
const itemLink = (it) => `https://www.wowhead.com/forever/item=${it.id}`;
async function toggleReagents(btn) {
  const id = Number(btn.dataset.reagents);
  const box = document.getElementById(`rg-${id}`);
  if (!box) return;
  if (!box.hidden) { box.hidden = true; btn.textContent = '+'; return; }
  box.hidden = false; btn.textContent = '−';
  if (!reagentCache.has(id)) {
    box.innerHTML = '<div class="small dim">Loading reagents…</div>';
    try { reagentCache.set(id, await api(`/tradeskills/recipe/${id}`)); } catch (e) { reagentCache.set(id, { error: e.message }); }
  }
  const d = reagentCache.get(id);
  box.innerHTML = d.error ? html`<div class="small dim">${d.error}</div>`.s
    : html`${d.makes ? html`<div class="small" style="margin-bottom:8px">Makes <a href="${itemLink(d.makes)}" target="_blank" rel="noopener">${d.makes.name}</a>${d.makes.quantity > 1 ? ` ×${d.makes.quantity}` : ''}</div>` : ''}
      ${d.reagents?.length ? html`<div class="reagent-list">${d.reagents.map((r) => html`<a class="reagent" href="${itemLink(r)}" target="_blank" rel="noopener"><b>${r.quantity}×</b> ${r.name}</a>`)}</div>`
        : html`<div class="small dim">No reagents listed.</div>`}`.s;
  try { window.$WowheadPower?.refreshLinks(); } catch { /* tooltips are optional */ }
}
