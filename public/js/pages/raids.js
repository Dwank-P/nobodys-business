import { api, can } from '../store.js';
import { html, render, icon } from '../ui.js';
import { raidCard, raidModal, seriesModal, quickEditModal } from '../components.js';
import { navigate } from '../app.js';

// A repeating raid shows once: its next date as the card, the later dates as chips under it
function collapseSeries(raids, when) {
  if (when === 'past') return raids.map((r) => ({ r, later: null }));
  const out = []; const bySeries = new Map();
  for (const r of raids) {
    if (!r.series_id) { out.push({ r, later: null }); continue; }
    const g = bySeries.get(r.series_id);
    if (g) g.later.push(r);
    else { const item = { r, later: [] }; bySeries.set(r.series_id, item); out.push(item); }
  }
  return out;
}

export async function raidsPage(view) {
  let when = new URLSearchParams(location.search).get('when') || 'upcoming';
  let layout = localStorage.getItem('rf-raids-layout') || 'cards';
  const today = new Date();
  let month = new Date(today.getFullYear(), today.getMonth(), 1);

  async function draw() {
    const cal = layout === 'calendar';
    const raids = await api(`/raids?when=${cal ? 'all' : when}`);
    const items = collapseSeries(raids, when);
    const byWeek = new Map();
    for (const it of items) {
      const d = new Date(it.r.starts_at);
      const monday = new Date(d); monday.setDate(d.getDate() - ((d.getDay() + 6) % 7)); monday.setHours(0, 0, 0, 0);
      const k = monday.toISOString();
      if (!byWeek.has(k)) byWeek.set(k, []);
      byWeek.get(k).push(it);
    }
    render(view, html`
      <div class="page-head">
        <div><h1>Raids</h1><div class="sub">Sign up, check compositions and see who is rostered.</div></div>
        <div class="actions">
          ${cal ? '' : html`<div class="btn-group">${['upcoming', 'past', 'all'].map((w) => html`<button class="btn sm ${when === w ? 'on' : ''}" data-when="${w}">${w[0].toUpperCase() + w.slice(1)}</button>`)}</div>`}
          <div class="btn-group">${[['cards', 'Cards'], ['list', 'List'], ['calendar', 'Calendar']].map(([k, l]) => html`<button class="btn sm ${layout === k ? 'on' : ''}" data-layout="${k}">${l}</button>`)}</div>
          ${can('raid_leader') ? html`<button class="btn primary" id="newraid">${icon('plus')}Schedule raid</button>` : ''}
        </div>
      </div>
      ${cal ? calendarView(raids, month)
        : !raids.length ? html`<div class="card empty">${icon('calendar')}<h3>No ${when === 'all' ? '' : when} raids</h3><p class="muted">${can('raid_leader') && when !== 'past' ? 'Schedule a raid to open signups.' : ''}</p></div>`
        : layout === 'list' ? listView(items)
          : [...byWeek.entries()].map(([wk, rs]) => html`
            <div style="margin-bottom:26px"><div class="row" style="margin-bottom:12px"><h3 class="muted" style="font-family:var(--font);font-size:12px;letter-spacing:.12em;text-transform:uppercase">Week of ${new Date(wk).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}</h3></div>
            <div class="raid-list">${rs.map((it) => raidCard(it.r, it.later))}</div></div>`)}
    `);
    view.querySelectorAll('[data-when]').forEach((b) => b.onclick = () => { when = b.dataset.when; history.replaceState({}, '', `/raids?when=${when}`); draw(); });
    view.querySelectorAll('[data-layout]').forEach((b) => b.onclick = () => { layout = b.dataset.layout; localStorage.setItem('rf-raids-layout', layout); draw(); });
    view.querySelector('#newraid')?.addEventListener('click', () => raidModal({ onSaved: (r) => (r?.id ? navigate(`/raids/${r.id}`) : draw()) }));
    view.querySelectorAll('tr[data-href]').forEach((tr) => tr.onclick = (e) => { if (!e.target.closest('[data-go],[data-series]')) navigate(tr.dataset.href); });
    // chips inside a card (which is itself a link)
    view.querySelectorAll('[data-go]').forEach((c) => c.onclick = (e) => { e.preventDefault(); e.stopPropagation(); navigate(c.dataset.go); });
    view.querySelectorAll('[data-series]').forEach((c) => c.onclick = (e) => { e.preventDefault(); e.stopPropagation(); seriesModal(Number(c.dataset.series), { onSaved: draw }); });
    if (cal) {
      view.querySelector('#calprev').onclick = () => { month = new Date(month.getFullYear(), month.getMonth() - 1, 1); draw(); };
      view.querySelector('#calnext').onclick = () => { month = new Date(month.getFullYear(), month.getMonth() + 1, 1); draw(); };
      view.querySelector('#caltoday').onclick = () => { month = new Date(today.getFullYear(), today.getMonth(), 1); draw(); };
      view.querySelectorAll('[data-ev]').forEach((b) => b.onclick = (e) => {
        e.preventDefault();
        const r = raids.find((x) => x.id === Number(b.dataset.ev));
        if (r && (r.can_manage || can('raid_leader'))) quickEditModal(r, { onSaved: draw });
        else navigate(`/raids/${b.dataset.ev}`);
      });
      view.querySelectorAll('[data-newday]').forEach((b) => b.onclick = () => {
        const d = new Date(b.dataset.newday); d.setHours(20, 0, 0, 0);
        raidModal({ start: d, onSaved: (r) => (r?.id ? navigate(`/raids/${r.id}`) : draw()) });
      });
    }
  }
  await draw();
}

function calendarView(raids, month) {
  const first = new Date(month);
  const start = new Date(first); start.setDate(1 - ((first.getDay() + 6) % 7)); // Monday on or before the 1st
  const days = Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
  const key = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const byDay = new Map();
  for (const r of raids) { const k = key(new Date(r.starts_at)); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(r); }
  for (const list of byDay.values()) list.sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const todayKey = key(new Date());
  const lead = can('raid_leader');
  return html`<div class="card cal">
    <div class="card-h"><button class="btn sm icon ghost" id="calprev" title="Previous month">‹</button>
      <h3 class="grow" style="text-align:center">${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h3>
      <button class="btn sm ghost" id="caltoday">Today</button><button class="btn sm icon ghost" id="calnext" title="Next month">›</button></div>
    <div class="cal-grid">
      ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => html`<div class="cal-dow">${d}</div>`)}
      ${days.map((d) => {
        const list = byDay.get(key(d)) || [];
        return html`<div class="cal-day ${d.getMonth() !== first.getMonth() ? 'other' : ''} ${key(d) === todayKey ? 'today' : ''}">
          <div class="cal-num">${d.getDate()}${lead && d >= new Date(new Date().toDateString()) ? html`<button class="cal-add" data-newday="${d.toISOString()}" title="Schedule a raid on this day">+</button>` : ''}</div>
          ${list.map((r) => html`<button class="cal-ev ${r.status} ${r.series_id ? 'rep' : ''}" data-ev="${r.id}" title="${r.title}${r.description ? `\n${r.description.slice(0, 200)}` : ''}">
            <span class="t">${new Date(r.starts_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span>
            <span class="n">${r.series_id ? '↻ ' : ''}${r.instance_short || r.title}</span>
            <span class="c">${r.signup_count}/${r.size}</span></button>`)}
        </div>`;
      })}
    </div>
    <div class="card-b small dim" style="border-top:1px solid var(--line-soft)">${lead ? 'Click a raid to move it, change its notes, or delete it. ↻ marks a repeating raid; changes here only affect that date.' : 'Click a raid to open it.'}</div>
  </div>`;
}

function listView(items) {
  return html`<div class="card table-wrap"><table class="table">
    <thead><tr><th>Date</th><th>Raid</th><th>Status</th><th>Tanks</th><th>Healers</th><th>DPS</th><th>Rostered</th><th>You</th></tr></thead>
    <tbody>${items.map(({ r, later }) => {
      const s = r.summary;
      return html`<tr data-href="/raids/${r.id}" style="cursor:pointer">
        <td class="nowrap">${new Date(r.starts_at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</td>
        <td><b>${r.title}</b> <span class="dim small">${r.instance_short || ''}</span>
          ${r.series ? html`<div class="small muted">${icon('refresh')} Every ${r.series.every_days} days${later?.length ? html` · then ${later.slice(0, 3).map((x) => html`<span class="chip" data-go="/raids/${x.id}">${new Date(x.starts_at).toLocaleString(undefined, { day: 'numeric', month: 'short' })}</span> `)}` : ''}
            ${can('raid_leader') ? html`<span class="chip ghost" data-series="${r.series.id}">Manage series</span>` : ''}</div>` : ''}</td>
        <td><span class="badge ${r.status === 'open' ? 'green' : r.status === 'cancelled' ? 'red' : r.status === 'locked' ? 'amber' : ''}">${r.status}</span></td>
        <td>${s.roles.tank}/${r.target_tanks}</td><td>${s.roles.healer}/${r.target_healers}</td><td>${s.roles.melee + s.roles.ranged}/${r.target_dps}</td>
        <td>${s.counts.roster}/${r.size}</td>
        <td>${r.my_signup ? html`<span class="badge green">${r.my_signup.roster_state === 'roster' ? 'Rostered' : r.my_signup.status}</span>` : html`<span class="dim">—</span>`}</td>
      </tr>`;
    })}</tbody></table></div>`;
}
