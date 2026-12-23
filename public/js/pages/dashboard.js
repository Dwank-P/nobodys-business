import { state, api, can } from '../store.js';
import { html, render, icon, relTime, roleIcon, ROLE_META } from '../ui.js';
import { raidCard, raidModal, characterModal, portrait, classColor, seriesModal } from '../components.js';
import { navigate } from '../app.js';
import { liveCards, newBoardModal } from './strategies.js';

export async function dashboardPage(view) {
  // waiting for approval: nothing of the guild's yet, just what to do meanwhile
  if (state.me.role === 'pending') {
    render(view, html`<div class="page-head"><div><h1>Welcome, ${state.me.display_name}</h1><div class="sub">Your account is waiting for an officer to approve it.</div></div>
      <div class="actions"><button class="btn primary" id="addchar">${icon('plus')}Add character</button></div></div>
      <div class="card card-b stack" style="gap:10px;max-width:640px">
        <div>While you wait, add your characters (or claim them from the guild roster on <a href="/characters" data-link>My characters</a>) so the officers can see who you are.</div>
        <div class="muted small">Once you're approved you'll see the guild's raids, bosses, strategy boards and everything else.</div>
      </div>`);
    view.querySelector('#addchar').onclick = () => characterModal({ onSaved: () => navigate('/characters') });
    return;
  }
  const [d, activity, live] = await Promise.all([api('/dashboard'), api('/activity?limit=12'), api('/live')]);
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const next = d.upcoming.find((r) => r.status !== 'cancelled');
  const totalChars = d.class_mix.reduce((a, c) => a + c.n, 0) || 1;
  const maxMix = Math.max(1, ...d.class_mix.map((c) => c.n));

  render(view, html`
    <div class="page-head">
      <div><h1>${greet}, ${state.me.display_name}</h1>
        <div class="sub">${next ? html`Next up: <b>${next.title}</b> ${relTime(next.starts_at)}` : 'No raids scheduled yet.'}</div></div>
      <div class="actions">
        <button class="btn" id="addchar">${icon('plus')}Add character</button>
        ${can('member') ? html`<button class="btn" id="newboard">${icon('map')}Strategy board</button>` : ''}
        ${can('raid_leader') ? html`<button class="btn primary" id="newraid">${icon('calendar')}Schedule raid</button>` : ''}
      </div>
    </div>

    ${state.me.role === 'pending' ? html`<div class="card card-b mt" style="margin:0 0 18px;border-color:rgba(240,173,78,.35)"><b>Your account is waiting for approval.</b> <span class="muted">An officer will let you in shortly. Meanwhile, <a href="/characters" data-link>add your characters</a> so they know who you are.</span></div>` : ''}

    ${live.length ? html`<div class="row" style="margin-bottom:10px"><h2>Live strategy boards</h2><a class="right small" href="/strategies" data-link>All boards →</a></div>
      <div style="margin-bottom:22px">${liveCards(live)}</div>` : ''}

    <div class="grid g-4">
      ${[['calendar', d.stats.upcoming, 'Upcoming raids'], ['users', d.stats.members, 'Guild members'], ['sword', d.stats.characters, 'Characters'], ['crown', d.stats.raids_total, 'Raids run']].map(([ic, v, l]) =>
        html`<div class="card stat"><div class="ic">${icon(ic)}</div><div><div class="v">${v}</div><div class="l">${l}</div></div></div>`)}
    </div>

    <div class="grid g-dash mt">
      <div class="stack" style="gap:18px">
        <div class="row"><h2>Upcoming raids</h2><a class="right small" href="/raids" data-link>View all →</a></div>
        ${d.upcoming.length ? html`<div class="raid-list">${groupSeries(d.upcoming).slice(0, 6).map((it) => raidCard(it.r, it.later))}</div>`
          : html`<div class="card empty">${icon('calendar')}<h3>No raids on the calendar</h3><p>${can('raid_leader') ? 'Schedule the first one to open signups.' : 'Your raid leaders have not scheduled anything yet.'}</p></div>`}
      </div>
      <div class="stack" style="gap:18px">
        <div class="card">
          <div class="card-h"><h3 class="grow">My characters</h3><a class="small" href="/characters" data-link>Manage</a></div>
          <div class="card-b stack" style="gap:10px">
            ${d.my_characters.length ? d.my_characters.map((c) => html`
              <div class="row" style="--cc:${classColor(c)}">
                ${portrait(c, 'width:40px;height:40px;font-size:15px;border-radius:10px')}
                <div style="flex:1;min-width:0"><div class="ellipsis" style="font-weight:600;color:${classColor(c)}">${c.full_name} ${c.is_main ? html`<span class="main-star">★</span>` : ''}</div>
                <div class="small muted row" style="gap:5px">${c.main_role ? roleIcon(c.main_role) : ''}${c.main_spec_name || 'No spec'} ${c.class_name || ''}${c.level ? ` · ${c.level}` : ''}</div></div>
                <a class="btn sm icon ghost" href="${c.armory_url}" target="_blank" rel="noopener" title="Armory">${icon('external')}</a>
              </div>`)
              : html`<div class="muted small">You have no characters yet. Add one to start signing up.</div>`}
          </div>
        </div>
        <div class="card">
          <div class="card-h"><h3 class="grow">Guild class mix</h3><span class="small dim">${totalChars} chars</span></div>
          <div class="card-b class-mix">
            ${d.class_mix.map((c) => html`<div class="r"><span class="cls" style="color:${c.color}">${c.name}</span>
              <div class="bar"><span style="width:${(c.n / maxMix) * 100}%;background:${c.color}"></span></div><span class="dim" style="text-align:right">${c.n}</span></div>`)}
          </div>
        </div>
        <div class="card">
          <div class="card-h"><h3 class="grow">Recent activity</h3></div>
          <div class="card-b stack" style="gap:10px">${activity.length ? activity.map(activityRow) : html`<div class="muted small">Nothing yet.</div>`}</div>
        </div>
      </div>
    </div>`);

  view.querySelector('#newraid')?.addEventListener('click', () => raidModal({ onSaved: (r) => (r?.id ? navigate(`/raids/${r.id}`) : null) }));
  view.querySelectorAll('[data-go]').forEach((c) => c.onclick = (e) => { e.preventDefault(); e.stopPropagation(); navigate(c.dataset.go); });
  view.querySelectorAll('[data-series]').forEach((c) => c.onclick = (e) => { e.preventDefault(); e.stopPropagation(); seriesModal(Number(c.dataset.series), { onSaved: () => navigate('/', { replace: true }) }); });
  view.querySelector('#newboard')?.addEventListener('click', () => newBoardModal());
  view.querySelector('#addchar').addEventListener('click', () => characterModal({ onSaved: () => dashboardPage(view) }));
}

const ACTIONS = {
  'signup.signed': ['check', 'signed up'], 'signup.tentative': ['clock', 'is tentative'], 'signup.late': ['clock', 'will be late'],
  'signup.absent': ['x', 'is absent'], 'signup.withdraw': ['x', 'withdrew'], 'raid.create': ['calendar', 'scheduled'],
  'raid.update': ['edit', 'edited'], 'raid.locked': ['lock', 'locked'], 'raid.cancelled': ['x', 'cancelled'], 'raid.completed': ['check', 'completed'],
  'raid.open': ['unlock', 'reopened'], 'roster.autofill': ['wand', 'auto-filled the roster for'], 'character.create': ['plus', 'added'],
  'user.role': ['shield', 'changed role:'], 'raid.manager.add': ['users', 'added a raid manager:'], 'discord.link': ['discord', 'linked Discord'],
  'user.register': ['user', 'joined'], 'character.delete': ['trash', 'removed'], 'raid.delete': ['trash', 'deleted raid'],
};
export function activityRow(a) {
  const [ic, verb] = ACTIONS[a.action] || ['activity', a.action];
  return html`<div class="row small" style="align-items:flex-start">
    <span style="color:var(--gold);margin-top:2px">${icon(ic, 'role-ic')}</span>
    <div style="flex:1;min-width:0"><b>${a.display_name || 'Someone'}</b> ${verb} ${a.details ? html`<span class="muted">${a.details}</span>` : ''}
      ${a.raid_title ? html` <a href="/raids/${a.raid_id}" data-link>${a.raid_title}</a>` : ''}
      <div class="dim" style="font-size:11.5px">${relTime(a.created_at)}</div></div></div>`;
}
export { ROLE_META };

function groupSeries(raids) {
  const out = []; const seen = new Map();
  for (const r of raids) {
    if (r.series_id && seen.has(r.series_id)) { seen.get(r.series_id).later.push(r); continue; }
    const it = { r, later: [] }; out.push(it); if (r.series_id) seen.set(r.series_id, it);
  }
  return out;
}
