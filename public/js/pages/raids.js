import { api, can } from '../store.js';
import { html, render, icon } from '../ui.js';
import { raidCard, raidModal } from '../components.js';
import { navigate } from '../app.js';

export async function raidsPage(view) {
  let when = new URLSearchParams(location.search).get('when') || 'upcoming';
  let layout = localStorage.getItem('rf-raids-layout') || 'cards';

  async function draw() {
    const raids = await api(`/raids?when=${when}`);
    const byWeek = new Map();
    for (const r of raids) {
      const d = new Date(r.starts_at);
      const monday = new Date(d); monday.setDate(d.getDate() - ((d.getDay() + 6) % 7)); monday.setHours(0, 0, 0, 0);
      const k = monday.toISOString();
      if (!byWeek.has(k)) byWeek.set(k, []);
      byWeek.get(k).push(r);
    }
    render(view, html`
      <div class="page-head">
        <div><h1>Raids</h1><div class="sub">Sign up, check compositions and see who is rostered.</div></div>
        <div class="actions">
          <div class="btn-group">${['upcoming', 'past', 'all'].map((w) => html`<button class="btn sm ${when === w ? 'on' : ''}" data-when="${w}">${w[0].toUpperCase() + w.slice(1)}</button>`)}</div>
          <div class="btn-group"><button class="btn sm ${layout === 'cards' ? 'on' : ''}" data-layout="cards">Cards</button><button class="btn sm ${layout === 'list' ? 'on' : ''}" data-layout="list">List</button></div>
          ${can('raid_leader') ? html`<button class="btn primary" id="newraid">${icon('plus')}Schedule raid</button>` : ''}
        </div>
      </div>
      ${!raids.length ? html`<div class="card empty">${icon('calendar')}<h3>No ${when === 'all' ? '' : when} raids</h3><p class="muted">${can('raid_leader') && when !== 'past' ? 'Schedule a raid to open signups.' : ''}</p></div>`
        : layout === 'list' ? listView(raids)
          : [...byWeek.entries()].map(([wk, rs]) => html`
            <div style="margin-bottom:26px"><div class="row" style="margin-bottom:12px"><h3 class="muted" style="font-family:var(--font);font-size:12px;letter-spacing:.12em;text-transform:uppercase">Week of ${new Date(wk).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}</h3></div>
            <div class="raid-list">${rs.map(raidCard)}</div></div>`)}
    `);
    view.querySelectorAll('[data-when]').forEach((b) => b.onclick = () => { when = b.dataset.when; history.replaceState({}, '', `/raids?when=${when}`); draw(); });
    view.querySelectorAll('[data-layout]').forEach((b) => b.onclick = () => { layout = b.dataset.layout; localStorage.setItem('rf-raids-layout', layout); draw(); });
    view.querySelector('#newraid')?.addEventListener('click', () => raidModal({ onSaved: (r) => navigate(`/raids/${r.id}`) }));
    view.querySelectorAll('tr[data-href]').forEach((tr) => tr.onclick = () => navigate(tr.dataset.href));
  }
  await draw();
}

function listView(raids) {
  return html`<div class="card table-wrap"><table class="table">
    <thead><tr><th>Date</th><th>Raid</th><th>Status</th><th>Tanks</th><th>Healers</th><th>DPS</th><th>Rostered</th><th>You</th></tr></thead>
    <tbody>${raids.map((r) => {
      const s = r.summary;
      return html`<tr data-href="/raids/${r.id}" style="cursor:pointer">
        <td class="nowrap">${new Date(r.starts_at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</td>
        <td><b>${r.title}</b> <span class="dim small">${r.instance_short || ''}</span></td>
        <td><span class="badge ${r.status === 'open' ? 'green' : r.status === 'cancelled' ? 'red' : r.status === 'locked' ? 'amber' : ''}">${r.status}</span></td>
        <td>${s.roles.tank}/${r.target_tanks}</td><td>${s.roles.healer}/${r.target_healers}</td><td>${s.roles.melee + s.roles.ranged}/${r.target_dps}</td>
        <td>${s.counts.roster}/${r.size}</td>
        <td>${r.my_signup ? html`<span class="badge green">${r.my_signup.roster_state === 'roster' ? 'Rostered' : r.my_signup.status}</span>` : html`<span class="dim">—</span>`}</td>
      </tr>`;
    })}</tbody></table></div>`;
}
