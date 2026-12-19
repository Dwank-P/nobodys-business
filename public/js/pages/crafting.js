import { state, api, can } from '../store.js';
import { html, render, icon, toast, busy, relTime, modal } from '../ui.js';

// Who can make it? Every guild member's professions and known recipes, read from the armory each day.
export async function craftingPage(view) {
  let q = new URLSearchParams(location.search).get('q') || '';
  let prof = new URLSearchParams(location.search).get('p') || '';
  let st = await api('/tradeskills/status');
  let overview = await api('/tradeskills');
  const classColor = (n) => state.meta.classes.find((c) => c.name === n)?.color || 'inherit';
  let results = null; let timer = null;
  let tab = new URLSearchParams(location.search).get('tab') || 'search';
  let statDays = 30;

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
          ${c.player && c.player !== state.me.display_name ? html`<button class="btn sm" data-request="${r.recipe_id}" data-crafter="${c.name}" data-player="${c.player}" data-recipe="${r.name}">${icon('discord')}Request</button>` : ''}
        </div>`)}</div></div></div>`)}</div>`.s;
    }
    box.querySelectorAll('[data-prof]').forEach((b) => b.onclick = () => { prof = b.dataset.prof; q = ''; draw(); runSearch(); });
    box.querySelectorAll('[data-reagents]').forEach((b) => b.onclick = () => toggleReagents(b));
    box.querySelectorAll('[data-request]').forEach((b) => b.onclick = () => requestCraft(b));
  }

  function draw() {
    const profs = overview.map((p) => p.profession);
    render(view, html`
      <div class="page-head"><div><h1>Crafting</h1><div class="sub">Who in the guild can make it? Professions and recipes from everyone's armory, updated daily.</div></div>
        <div class="actions">${can('admin') && st.armory_enabled ? html`<button class="btn sm" id="resync">${icon('refresh')}Update now</button>` : ''}</div></div>
      <div class="tabs">${[['search', 'Find a crafter'], ['requests', 'Requests'], ['stats', 'Stats']].map(([k, l]) => html`<a href="?tab=${k}" class="${tab === k ? 'on' : ''}" data-tab="${k}">${l}</a>`)}</div>
      ${tab === 'requests' ? html`<div id="reqs"></div>` : tab === 'stats' ? html`<div id="stats"></div>` : html`
      ${!st.armory_enabled ? html`<div class="card card-b small muted" style="margin-bottom:16px">Needs the Blizzard API keys on the server.</div>` : ''}
      <div class="card card-b" style="margin-bottom:18px">
        <div class="row" style="gap:10px;flex-wrap:wrap">
          <input id="q" placeholder="Search recipes: Flask of Supreme Power, Crusader, Arcanite Reaper…" value="${q}" style="flex:1;min-width:240px" autofocus />
          <select id="prof"><option value="">All professions</option>${profs.map((p) => html`<option ${p === prof ? 'selected' : ''}>${p}</option>`)}</select>
        </div>
        <div class="small dim" style="margin-top:8px">${st.checked_at ? `Read ${st.characters} characters ${relTime(st.checked_at)} · ${st.with_professions} with professions` : st.state === 'running' ? 'Reading the armory now…' : 'Not read yet; the first read starts shortly after the site starts.'}
          · Characters appear after they log out, as the armory updates then.</div>
      </div>
      <div id="results"></div>`}`);
    view.querySelectorAll('[data-tab]').forEach((a) => a.onclick = (e) => { e.preventDefault(); tab = a.dataset.tab; history.replaceState({}, '', `/crafting?tab=${tab}`); draw(); });
    if (tab === 'requests') return drawRequests(view.querySelector('#reqs'));
    if (tab === 'stats') return drawStats(view.querySelector('#stats'));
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
  // ---- requests: asked by you, and asked of you ----
  async function drawRequests(box) {
    const list = await api('/tradeskills/requests');
    const STATE = { pending: ['amber', 'Sending'], posting: ['amber', 'Sending'], open: ['amber', 'Open'], completed: ['green', 'Completed'], declined: ['', 'Declined'], cancelled: ['', 'Cancelled'] };
    const row = (r) => {
      const [cls, label] = STATE[r.state] || ['', r.state];
      const open = ['open', 'pending', 'posting'].includes(r.state);
      return html`<tr><td><b>${r.recipe}</b><div class="small dim">${r.profession || ''}</div></td>
        <td>${r.mine_as === 'requester' ? html`${r.crafter} <span class="dim small">(${r.crafter_player})</span>` : r.requester}</td>
        <td><span class="badge ${cls}">${label}</span>${open ? html`<div class="small dim" style="margin-top:4px">${r.crafter_done ? 'crafted ✓' : 'not crafted yet'} · ${r.requester_done ? 'received ✓' : 'not received yet'}</div>` : ''}</td>
        <td class="small dim">${relTime(r.created_at)}</td>
        <td class="nowrap">${open ? (r.mine_as === 'crafter'
          ? html`${r.crafter_done ? '' : html`<button class="btn sm primary" data-act="crafted" data-id="${r.id}">Crafted</button>`} <button class="btn sm ghost" data-act="decline" data-id="${r.id}">Decline</button>`
          : html`${r.requester_done ? '' : html`<button class="btn sm primary" data-act="received" data-id="${r.id}">Received</button>`} <button class="btn sm ghost" data-act="cancel" data-id="${r.id}">Cancel</button>`) : ''}</td></tr>`;
    };
    const asked = list.filter((r) => r.mine_as === 'requester'); const ofMe = list.filter((r) => r.mine_as === 'crafter');
    const table = (rows, who) => (rows.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>Recipe</th><th>${who}</th><th>Status</th><th>Asked</th><th></th></tr></thead><tbody>${rows.map(row)}</tbody></table></div>`
      : html`<div class="card-b small muted">None yet.</div>`);
    box.innerHTML = html`<div class="stack" style="gap:18px">
      <div class="card"><div class="card-h"><h3 class="grow">Asked of you</h3></div>${table(ofMe, 'From')}</div>
      <div class="card"><div class="card-h"><h3 class="grow">Your requests</h3></div>${table(asked, 'Crafter')}</div>
      <div class="small dim">Mark requests here or with the buttons in the Discord thread; both stay in step. A request completes when the crafter marks it crafted and you mark it received.</div></div>`.s;
    box.querySelectorAll('[data-act]').forEach((b) => b.onclick = async () => {
      busy(b);
      try { await api(`/tradeskills/requests/${b.dataset.id}/${b.dataset.act}`, { method: 'POST', body: {} }); drawRequests(box); window.dispatchEvent(new Event('rf-requests-changed')); }
      catch (e) { toast(e.message, 'err'); busy(b, false); }
    });
  }

  // ---- stats: who crafts for the guild (e.g. for DKP) ----
  async function drawStats(box) {
    const s = await api(`/tradeskills/stats?days=${statDays}`);
    const t = s.totals || {};
    box.innerHTML = html`<div class="row" style="gap:8px;margin-bottom:14px;flex-wrap:wrap">
        <div class="btn-group">${[[7, '7 days'], [30, '30 days'], [90, '90 days'], [0, 'All time']].map(([d, l]) => html`<button class="btn sm ${statDays === d ? 'on' : ''}" data-days="${d}">${l}</button>`)}</div>
        <span class="grow"></span><a class="btn sm" href="/api/tradeskills/stats.csv?days=${statDays}" download>${icon('download')}Export CSV</a></div>
      <div class="grid g-4" style="margin-bottom:16px">${[['Requests', t.requests], ['Completed', t.completed], ['Open', t.open], ['Declined / cancelled', (t.declined || 0) + (t.cancelled || 0)]].map(([l, v]) => html`<div class="card card-b"><div class="small dim">${l}</div><div style="font-size:26px;font-weight:700">${v || 0}</div></div>`)}</div>
      <div class="grid g-2">
        <div class="card"><div class="card-h"><h3 class="grow">Crafters</h3><span class="small dim">for the guild</span></div>
          ${s.crafters.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>Player</th><th class="num">Completed</th><th class="num">Asked</th><th class="num">People helped</th><th class="num">Avg time</th></tr></thead><tbody>
            ${s.crafters.map((c) => html`<tr><td>${c.player}</td><td class="num"><b>${c.completed || 0}</b></td><td class="num">${c.asked}</td><td class="num">${c.people_helped}</td><td class="num small dim">${c.avg_hours != null ? `${c.avg_hours} h` : '—'}</td></tr>`)}</tbody></table></div>` : html`<div class="card-b small muted">No requests in this period.</div>`}</div>
        <div class="stack" style="gap:16px">
          <div class="card"><div class="card-h"><h3 class="grow">Most requested</h3></div>
            ${s.recipes.length ? html`<div class="card-b stack" style="gap:6px">${s.recipes.map((r) => html`<div class="row small" style="gap:8px"><span class="grow">${r.recipe} <span class="dim">${r.profession || ''}</span></span><span>${r.completed || 0}/${r.requests}</span></div>`)}</div>` : html`<div class="card-b small muted">Nothing yet.</div>`}</div>
          <div class="card"><div class="card-h"><h3 class="grow">Requesters</h3></div>
            ${s.requesters.length ? html`<div class="card-b stack" style="gap:6px">${s.requesters.map((r) => html`<div class="row small" style="gap:8px"><span class="grow">${r.player}</span><span class="dim">${r.completed || 0} completed of ${r.requests}</span></div>`)}</div>` : html`<div class="card-b small muted">Nothing yet.</div>`}</div>
        </div></div>`.s;
    box.querySelectorAll('[data-days]').forEach((b) => b.onclick = () => { statDays = Number(b.dataset.days); drawStats(box); });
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
    : html`${d.makes ? html`<div class="small makes">Makes <a class="reagent" href="${itemLink(d.makes)}" target="_blank" rel="noopener"><img src="/api/item-icon/${d.makes.id}" alt="" loading="lazy" />${d.makes.name}${d.makes.quantity > 1 ? ` ×${d.makes.quantity}` : ''}</a></div>` : ''}
      ${d.reagents?.length ? html`<div class="reagent-list">${d.reagents.map((r) => html`<a class="reagent" href="${itemLink(r)}" target="_blank" rel="noopener"><img src="/api/item-icon/${r.id}" alt="" loading="lazy" /><b>${r.quantity}×</b> ${r.name}</a>`)}</div>`
        : html`<div class="small dim">No reagents listed.</div>`}`.s;
  try { window.$WowheadPower?.refreshLinks(); } catch { /* tooltips are optional */ }
}

// Ask a crafter for a recipe: the Discord bot opens a private thread with the two of you.
// The explanation shows the first time (unless "don't show again" was ticked).
async function requestCraft(btn) {
  const { request: id, crafter, player, recipe } = btn.dataset;
  const send = async (note) => {
    busy(btn);
    try {
      const r = await api('/tradeskills/request', { method: 'POST', body: { recipe_id: Number(id), crafter, note } });
      toast(`Request sent. Check Discord: the bot is opening a private thread with you and ${r.crafter_player}.`);
      // tell them if the bot couldn't do it
      for (let i = 0; i < 10; i++) {
        await new Promise((res) => setTimeout(res, 2000));
        const st = await api(`/tradeskills/request/${r.id}`).catch(() => null);
        if (st?.state === 'failed') { toast(`The bot couldn't send it: ${st.error}`, 'err'); break; }
        if (st?.state === 'open') break;
      }
    } catch (e) { toast(e.message, 'err'); }
    busy(btn, false);
  };
  let skip = false; try { skip = localStorage.getItem('rf-craft-request-ok') === '1'; } catch { /* */ }
  if (skip) return send('');
  const { el, close } = modal({
    title: 'Request this recipe?',
    body: html`<div class="stack" style="gap:12px">
      <p style="margin:0">The Discord bot will open a <b>private thread</b> with you and <b>${player}</b> (${crafter}) asking for <b>${recipe}</b>, with its reagents. Only the two of you and the bot can see it. If you already have a thread together, it's used again.</p>
      <label class="field">Note for them (optional)<textarea id="crnote" rows="3" maxlength="300" placeholder="e.g. I have the mats, can meet in Ironforge tonight"></textarea></label>
      <label class="check"><input type="checkbox" id="crskip" /> Don't show this again</label></div>`,
    footer: html`<button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="crsend">${icon('discord')}Send request</button>`,
  });
  el.querySelector('#crsend').onclick = () => {
    if (el.querySelector('#crskip').checked) { try { localStorage.setItem('rf-craft-request-ok', '1'); } catch { /* */ } }
    const note = el.querySelector('#crnote').value.trim();
    close(); send(note);
  };
}
