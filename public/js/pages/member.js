// A member's page for officers: attendance, points, private notes, and a timeline of raids, loot, bench and rank changes.
import { state, api, can } from '../store.js';
import { html, render, icon, toast, busy, relTime, confirmDialog } from '../ui.js';
import { classColor, gearScoreSlot } from '../components.js';

const KIND = {
  attendance: ['calendar', ''], noshow: ['x', 'red-t'], bench: ['bench', 'dim'], absent: ['x', 'dim'], loot: ['crown', 'gold-t'],
  points: ['plus', 'dim'], rank: ['shield', ''], joined: ['user', 'dim'], note: ['edit', 'amber-t'],
};

export async function memberPage(view, id) {
  if (!can('raid_leader')) { render(view, html`<div class="card empty">${icon('lock')}<h3>Officers only</h3></div>`); return; }
  let d;
  try { d = await api(`/members/${id}/history`); } catch (e) { render(view, html`<div class="card empty">${e.message}</div>`); return; }
  let filter = 'all';
  const draw = () => {
    const a = d.attendance;
    const list = d.timeline.filter((e) => filter === 'all' || (filter === 'raids' ? ['attendance', 'noshow', 'bench', 'absent'].includes(e.kind) : filter === 'loot' ? e.kind === 'loot' : filter === 'notes' ? e.kind === 'note' : e.kind === filter));
    render(view, html`
      <div class="page-head"><div><h1>${d.user.display_name}</h1>
        <div class="sub">${d.user.title ? `${d.user.title} · ` : ''}${d.user.role.replace('_', ' ')}${d.user.discord_name ? ` · @${d.user.discord_name}` : ''} · joined ${relTime(d.user.created_at)}</div></div>
        <div class="actions"><a class="btn sm" href="/members" data-link>${icon('users')}All members</a></div></div>
      <div class="grid g-4" style="margin-bottom:18px">
        <div class="card card-b"><div class="small dim">Attendance</div><div style="font-size:24px;font-weight:700" class="${a?.pct >= 80 ? 'green-t' : a?.pct >= 50 ? 'amber-t' : a?.pct != null ? 'red-t' : ''}">${a?.pct != null ? `${a.pct}%` : '—'}</div><div class="small dim">${a ? `${a.attended} of ${a.counted} raids` : 'not tracked yet'}</div></div>
        <div class="card card-b"><div class="small dim">Late · left early</div><div style="font-size:24px;font-weight:700">${a ? `${a.late} · ${a.left_early}` : '—'}</div></div>
        <div class="card card-b"><div class="small dim">No-shows · benched</div><div style="font-size:24px;font-weight:700" class="${a?.no_shows ? 'red-t' : ''}">${a ? `${a.no_shows} · ${a.benched}` : '—'}</div></div>
        <div class="card card-b"><div class="small dim">DKP</div><div style="font-size:24px;font-weight:700">${d.dkp != null ? Math.round(d.dkp * 10) / 10 : '—'}</div></div>
      </div>
      <div class="card" style="margin-bottom:18px">
        <div class="card-h"><h3 class="grow">Characters</h3><span class="small dim">${d.characters.length || 'none yet'}</span></div>
        ${d.characters.length ? html`<div class="table-wrap"><table class="table">
          <thead><tr><th>Character</th><th>Class</th><th>Spec</th><th>Level</th><th>Item level</th><th>Last checked</th><th></th></tr></thead>
          <tbody>${d.characters.map((c) => html`<tr>
            <td><b style="color:${classColor(c)}">${c.full_name}</b>${gearScoreSlot(c.id)}${c.is_main ? html` <span class="badge" title="Main character">Main</span>` : ''}${c.is_pug ? html` <span class="badge dim">pug</span>` : ''}</td>
            <td>${c.class_name || '—'}</td>
            <td>${c.main_spec_name || '—'}${c.off_spec_name ? html`<span class="small dim"> / ${c.off_spec_name}</span>` : ''}</td>
            <td>${c.level || '—'}</td>
            <td>${c.item_level || '—'}</td>
            <td class="small dim">${c.last_synced ? relTime(c.last_synced) : 'never'}${c.sync_error ? html` <span class="red-t" title="${c.sync_error}">${icon('alert')}</span>` : ''}</td>
            <td class="nowrap"><a class="btn sm icon ghost" href="${c.armory_url}" target="_blank" rel="noopener" title="Armory">${icon('external')}</a></td>
          </tr>`)}</tbody></table></div>`
        : html`<div class="card-b small dim">They haven't added a character yet.</div>`}
      </div>
      <div class="grid g-2" style="align-items:start;grid-template-columns:1fr 2fr">
        <div class="card">
          <div class="card-h"><h3 class="grow">Officer notes</h3><span class="small dim">${icon('lock', 'role-ic')} raid leaders and up</span></div>
          <div class="card-b stack" style="gap:10px">
            <textarea id="mn-text" rows="3" maxlength="2000" placeholder="e.g. Asked to swap to resto for Hyjal. Very reliable on Thursdays."></textarea>
            <div><button class="btn sm primary" id="mn-add">Add note</button></div>
            ${d.notes.length ? d.notes.map((n) => html`<div class="note-item"><div class="small dim">${n.author || 'Someone'} · ${relTime(n.created_at)}
              ${n.author_id === state.me.id || can('admin') ? html` · <a href="#" data-del="${n.id}">delete</a>` : ''}</div><div style="white-space:pre-wrap">${n.text}</div></div>`) : html`<div class="small dim">No notes yet. ${d.user.display_name} can't see these.</div>`}
          </div>
        </div>
        <div class="card">
          <div class="card-h"><h3 class="grow">History</h3>
            <div class="tabs sm" style="margin:0">${[['all', 'All'], ['raids', 'Raids'], ['loot', 'Loot'], ['points', 'Points'], ['rank', 'Rank'], ['notes', 'Notes']].map(([k, l]) => html`<a href="#" data-f="${k}" class="${filter === k ? 'on' : ''}">${l}</a>`)}</div></div>
          <div class="card-b stack" style="gap:2px">
            ${list.length ? list.map((e) => { const [ic, cls] = KIND[e.kind] || ['activity', '']; return html`<div class="tl-row">
              <span class="tl-ic ${cls}">${icon(ic, 'role-ic')}</span>
              <span class="grow">${e.raid_id ? html`<a href="/raids/${e.raid_id}" data-link class="${cls}">${e.text}</a>` : html`<span class="${cls}" style="${e.kind === 'note' ? 'white-space:pre-wrap' : ''}">${e.text}</span>`}${e.detail ? html` <span class="small dim">· ${e.detail}</span>` : ''}${e.author ? html` <span class="small dim">· ${e.author}</span>` : ''}</span>
              <span class="small dim nowrap" title="${new Date(e.at).toLocaleString()}">${new Date(e.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: '2-digit' })}</span></div>`; })
            : html`<div class="small dim">Nothing here yet.</div>`}
          </div>
        </div>
      </div>`);
    view.querySelectorAll('[data-f]').forEach((x) => x.onclick = (e) => { e.preventDefault(); filter = x.dataset.f; draw(); });
    view.querySelector('#mn-add').onclick = async (e) => {
      busy(e.currentTarget);
      try { await api(`/members/${id}/notes`, { method: 'POST', body: { text: view.querySelector('#mn-text').value } }); d = await api(`/members/${id}/history`); toast('Note added'); draw(); }
      catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    };
    view.querySelectorAll('[data-del]').forEach((x) => x.onclick = async (e) => {
      e.preventDefault();
      if (!(await confirmDialog('Delete this note?', 'It goes for good.', { ok: 'Delete' }))) return;
      try { await api(`/member-notes/${x.dataset.del}`, { method: 'DELETE' }); d = await api(`/members/${id}/history`); draw(); } catch (err) { toast(err.message, 'err'); }
    });
  };
  draw();
}
