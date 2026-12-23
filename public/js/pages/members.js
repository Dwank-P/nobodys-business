import { state, api, can, loadMeta } from '../store.js';
import { rerenderShell } from '../app.js';
import { userAvatar, html, render, icon, USER_ROLES, relTime, toast, confirmDialog, modal, initials, copyText, busy } from '../ui.js';

const ROLE_HELP = {
  owner: 'Runs the website: full control, including granting admin. Not an in-game rank.',
  admin: 'Manages members, roles, settings, classes, specs and every raid.',
  raid_leader: 'Creates and manages all raids, rosters and Discord posts.',
  member: 'Adds characters and signs up for raids.',
  pug: "From outside the guild: sees only the raids their character is in (and can soft reserve there), boss pages and strategy boards.",
  pending: 'Awaiting approval. Can only add or claim their characters until approved.',
};

export async function membersPage(view) {
  let users = await api('/users');
  // attendance per member (raid leaders and up)
  const att = can('raid_leader') ? await api('/attendance').catch(() => null) : null;
  const attOf = new Map((att?.members || []).filter((m) => m.user_id).map((m) => [m.user_id, m]));
  let invites = can('admin') ? await api('/invites') : [];
  let q = '';
  const inviteUrl = (code) => `${location.origin}/invite/${code}`;
  const expiryText = (i) => (i.expires_at ? (new Date(i.expires_at) > new Date() ? `expires ${relTime(i.expires_at)}` : 'expired') : 'never expires');

  function assignable(target) {
    if (!can('admin') || target.id === state.me.id) return [];
    const isOwner = state.me.role === 'owner';
    if (!isOwner && ['admin', 'owner'].includes(target.role)) return [];
    return isOwner ? ['pending', 'pug', 'member', 'raid_leader', 'admin', 'owner'] : ['pending', 'pug', 'member', 'raid_leader'];
  }

  function draw() {
    const list = users.filter((u) => !q || `${u.display_name} ${u.username || ''} ${u.discord_name || ''}`.toLowerCase().includes(q.toLowerCase()));
    const pending = users.filter((u) => u.role === 'pending');
    render(view, html`
      <div class="page-head"><div><h1>Members</h1><div class="sub">${users.length} members. ${can('admin') ? (state.meta.role_sync ? 'Roles follow Discord roles. Changing one here sets it by hand, which Discord sync then leaves alone.' : 'Change roles to authorise raid leaders and admins.') : ''}</div></div>
        ${can('admin') ? html`<div class="actions"><a class="btn sm" href="/admin/discord" data-link>${icon('discord')}Sign-in rules</a></div>` : ''}</div>

      ${can('admin') && pending.length ? html`<div class="card" style="margin-bottom:18px;border-color:rgba(240,173,78,.35)">
        <div class="card-h"><h3 class="grow">Waiting for approval</h3><span class="badge amber">${pending.length}</span></div>
        <div class="card-b stack">${pending.map((u) => html`<div class="row">${userAvatar(u)}<div style="flex:1"><b>${u.display_name}</b> <span class="dim small">@${u.username} · joined ${relTime(u.created_at)}</span></div>
          <button class="btn sm primary" data-approve="${u.id}">${icon('check')}Approve</button><button class="btn sm" data-approve="${u.id}" data-as="pug" title="Let them in as a pug: only the raids they're added to, bosses and boards">As pug</button><button class="btn sm danger" data-del="${u.id}">Reject</button></div>`)}</div></div>` : ''}

      ${can('admin') ? html`<div class="card" style="margin-bottom:18px">
        <div class="card-h"><h3 class="grow">Invite links</h3><span class="small dim">People who join with a link skip approval</span></div>
        <div class="card-b stack" style="gap:12px">
          <div class="row wrap" style="gap:8px">
            <select id="inv-exp" style="width:auto">${[[24, 'Expires in 1 day'], [168, 'Expires in 7 days'], [720, 'Expires in 30 days'], [0, 'Never expires']].map(([v, l]) => html`<option value="${v}" ${v === 168 ? 'selected' : ''}>${l}</option>`)}</select>
            <select id="inv-uses" style="width:auto">${[[1, '1 use'], [5, '5 uses'], [25, '25 uses'], ['', 'Unlimited uses']].map(([v, l]) => html`<option value="${v}">${l}</option>`)}</select>
            <select id="inv-role" style="width:auto"><option value="member">Joins as Member</option><option value="raid_leader">Joins as Raid Leader</option></select>
            <input id="inv-note" placeholder="Note (optional), e.g. Discord announcement" maxlength="80" style="flex:1;min-width:180px" />
            <button class="btn primary" id="inv-new">${icon('link')}Create link</button>
          </div>
          ${invites.length ? html`<div class="table-wrap"><table class="table">
            <thead><tr><th>Link</th><th>Joins as</th><th>Used</th><th>Expiry</th><th>Note</th><th></th></tr></thead>
            <tbody>${invites.map((i) => html`<tr style="${i.status === 'inactive' ? 'opacity:.5' : ''}">
              <td><code class="small">/invite/${i.code}</code></td>
              <td><span class="badge ${USER_ROLES[i.role].badge}">${USER_ROLES[i.role].label}</span></td>
              <td>${i.uses}${i.max_uses != null ? ` / ${i.max_uses}` : ' / ∞'}</td>
              <td class="small">${i.revoked ? 'Turned off' : expiryText(i)}</td>
              <td class="small muted">${i.note || ''}</td>
              <td class="nowrap">${i.status === 'active' ? html`<button class="btn sm" data-copy="${i.code}">${icon('copy')}Copy</button><button class="btn sm ghost" data-revoke="${i.id}">Turn off</button>` : html`<span class="small dim">${i.reason}</span>`}</td>
            </tr>`)}</tbody></table></div>` : html`<div class="small muted">No invite links yet.</div>`}
        </div></div>` : ''}

      <datalist id="title-suggest">${['Guild Master', 'Officer', 'Raid Leader', 'Class Lead', 'Recruiter', 'Raider', 'Social'].map((t) => html`<option value="${t}"></option>`)}</datalist>
      <div class="grid g-4" style="margin-bottom:18px">${['owner', 'admin', 'raid_leader', 'member'].map((r) => html`
        <div class="card card-b"><div class="row" style="gap:8px"><span class="badge ${USER_ROLES[r].badge}">${icon(USER_ROLES[r].icon, 'role-ic')}${USER_ROLES[r].label}</span><b class="right">${users.filter((u) => u.role === r).length}</b></div>
        <div class="small dim" style="margin-top:8px">${ROLE_HELP[r]}</div></div>`)}</div>

      <div class="card">
        <div class="card-h"><div class="search grow">${icon('search')}<input id="q" placeholder="Search members" value="${q}" /></div></div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Member</th><th>Guild title</th><th>Site role</th><th>Discord</th><th>Characters</th>${att ? html`<th title="${att.tracked} raids with attendance in the last ${att.weeks} weeks">Attendance</th>` : ''}<th>Last seen</th><th></th></tr></thead>
          <tbody>${list.map((u) => {
            const opts = assignable(u);
            return html`<tr>
              <td><span class="row">${userAvatar(u)}<span>${can('raid_leader') && (u.id !== state.me.id || can('admin')) ? html`<a href="/members/${u.id}" data-link title="History and officer notes"><b>${u.display_name}</b></a>` : html`<b>${u.display_name}</b>`}<br /><span class="small dim">${u.username ? `@${u.username}` : 'Discord login'}</span></span></span></td>
              <td>${can('admin') ? html`<input class="title-input" data-title="${u.id}" value="${u.title || ''}" placeholder="e.g. Guild Master" maxlength="32" list="title-suggest" />`
                : u.title ? html`<span class="badge gold">${icon('crown', 'role-ic')}${u.title}</span>` : html`<span class="dim">—</span>`}</td>
              <td>${opts.length ? html`<select data-role="${u.id}" style="width:auto;padding:6px 10px">${opts.map((r) => html`<option value="${r}" ${u.role === r ? 'selected' : ''}>${USER_ROLES[r].label}</option>`)}</select>`
                : html`<span class="badge ${USER_ROLES[u.role].badge}">${icon(USER_ROLES[u.role].icon, 'role-ic')}${USER_ROLES[u.role].label}</span>`}
                ${state.meta.role_sync && u.discord_id && u.role !== 'owner' ? (u.role_locked
                  ? html`<div class="small dim" style="margin-top:4px">Set by hand${opts.length ? html` · <a href="#" data-unlock="${u.id}">use Discord roles</a>` : ''}</div>`
                  : html`<div class="small discord" style="margin-top:4px">${icon('discord', 'role-ic')} from Discord roles</div>`) : ''}</td>
              <td>${u.discord_name ? html`<span class="discord">${icon('discord', 'role-ic')} @${u.discord_name}</span>` : html`<span class="dim">Not linked</span>`}</td>
              <td>${u.char_count}</td>
              ${att ? html`<td>${(() => { const m = attOf.get(u.id); if (!m || m.pct == null) return html`<span class="dim">—</span>`;
                const extra = [m.late && `${m.late} late`, m.left_early && `${m.left_early} left early`, m.no_shows && `${m.no_shows} no-show${m.no_shows === 1 ? '' : 's'}`, m.benched && `${m.benched} benched`].filter(Boolean);
                return html`<b class="${m.pct >= 80 ? 'green-t' : m.pct >= 50 ? 'amber-t' : 'red-t'}">${m.pct}%</b> <span class="small dim">${m.attended}/${m.counted}</span>${extra.length ? html`<br /><span class="small ${m.no_shows ? 'red-t' : 'dim'}">${extra.join(' · ')}</span>` : ''}`; })()}</td>` : ''}
              <td class="small dim">${u.last_seen ? relTime(u.last_seen) : '—'}</td>
              <td class="nowrap">${opts.length ? html`<button class="btn sm icon ghost" data-pw="${u.id}" title="Reset password">${icon('lock')}</button><button class="btn sm icon ghost" data-del="${u.id}" title="Remove">${icon('trash')}</button>` : ''}</td>
            </tr>`;
          })}</tbody></table></div></div>`);

    view.querySelector('#inv-new')?.addEventListener('click', async (e) => {
      busy(e.currentTarget);
      try {
        const inv = await api('/invites', { method: 'POST', body: { expires_hours: Number(view.querySelector('#inv-exp').value), max_uses: view.querySelector('#inv-uses').value || null, role: view.querySelector('#inv-role').value, note: view.querySelector('#inv-note').value } });
        await copyText(inviteUrl(inv.code));
        invites = await api('/invites'); draw();
      } catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    });
    view.querySelectorAll('[data-copy]').forEach((b) => b.onclick = () => copyText(inviteUrl(b.dataset.copy)));
    view.querySelectorAll('[data-revoke]').forEach((b) => b.onclick = async () => {
      await api(`/invites/${b.dataset.revoke}`, { method: 'DELETE' }); toast('Invite link turned off');
      invites = await api('/invites'); draw();
    });
    const qi = view.querySelector('#q');
    qi.oninput = () => { q = qi.value; draw(); const n = view.querySelector('#q'); n.focus(); n.setSelectionRange(q.length, q.length); };
    view.querySelectorAll('[data-role]').forEach((s) => s.onchange = async () => {
      const u = users.find((x) => x.id === Number(s.dataset.role));
      if (s.value === 'owner' && !(await confirmDialog('Transfer site ownership?', `${u.display_name} becomes Site Owner (full control of this website) and you become an admin.`, { ok: 'Transfer' }))) { s.value = u.role; return; }
      await setRole(u, s.value);
    });
    view.querySelectorAll('[data-title]').forEach((inp) => inp.onchange = async () => {
      try { await api(`/users/${inp.dataset.title}`, { method: 'PATCH', body: { title: inp.value.trim() } }); toast(inp.value.trim() ? `Title set: ${inp.value.trim()}` : 'Title removed'); users = await api('/users'); if (Number(inp.dataset.title) === state.me.id) { await loadMeta(); rerenderShell(); } }
      catch (err) { toast(err.message, 'err'); }
    });
    view.querySelectorAll('[data-unlock]').forEach((a) => a.onclick = async (e) => {
      e.preventDefault();
      try { await api(`/users/${a.dataset.unlock}`, { method: 'PATCH', body: { role_from_discord: true } }); toast('Now following Discord roles'); users = await api('/users'); draw(); }
      catch (err) { toast(err.message, 'err'); }
    });
    view.querySelectorAll('[data-approve]').forEach((b) => b.onclick = () => setRole(users.find((x) => x.id === Number(b.dataset.approve)), b.dataset.as || 'member'));
    view.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
      const u = users.find((x) => x.id === Number(b.dataset.del));
      if (!(await confirmDialog(`Remove ${u.display_name}?`, 'Their account is deleted. Their characters are released: they stay on the Characters page as unclaimed, so they (or a new account) can claim them again.', { ok: 'Remove' }))) return;
      try { await api(`/users/${u.id}`, { method: 'DELETE' }); users = await api('/users'); toast('Member removed'); draw(); }
      catch (e) { toast(e.message, 'err'); }
    });
    view.querySelectorAll('[data-pw]').forEach((b) => b.onclick = () => {
      const u = users.find((x) => x.id === Number(b.dataset.pw));
      const { el, close } = modal({
        title: `Reset password for ${u.display_name}`,
        body: html`<label class="field">New password<input id="np" type="text" minlength="8" placeholder="At least 8 characters" /></label><div class="hint" style="margin-top:8px">They will be signed out everywhere. Share the new password privately.</div>`,
        footer: html`<button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="ok">Reset password</button>`,
      });
      el.querySelector('#ok').onclick = async () => {
        try { await api(`/users/${u.id}`, { method: 'PATCH', body: { reset_password: el.querySelector('#np').value } }); toast('Password reset'); close(); }
        catch (e) { toast(e.message, 'err'); }
      };
    });
  }

  async function setRole(u, role) {
    try {
      await api(`/users/${u.id}`, { method: 'PATCH', body: { role } });
      toast(`${u.display_name} is now ${USER_ROLES[role].label}`);
      if (role === 'owner') location.reload();
      users = await api('/users'); draw();
      if (role !== 'pending') { await loadMeta(); rerenderShell(); }
    } catch (e) { toast(e.message, 'err'); users = await api('/users'); draw(); }
  }

  draw();
}
