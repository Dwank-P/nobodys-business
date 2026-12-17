import { state, api, can, loadMeta } from '../store.js';
import { html, render, icon, roleIcon, ROLE_META, toast, confirmDialog, formData, busy } from '../ui.js';
import { activityRow } from './dashboard.js';
import { loadChannels, channelPicker } from '../components.js';
import { navigate, rerenderShell } from '../app.js';

export async function adminPage(view, section = 'settings') {
  if (!can('admin')) {
    render(view, html`<div class="card empty">${icon('lock')}<h3>Admins only</h3><p>Ask your guild master for access.</p></div>`);
    return;
  }
  const tabs = html`<div class="tabs">${[['settings', 'Settings'], ['specs', 'Classes & specs'], ['instances', 'Raid instances'], ['activity', 'Activity log']].map(([k, l]) =>
    html`<a href="/admin${k === 'settings' ? '' : `/${k}`}" data-link class="${section === k ? 'on' : ''}">${l}</a>`)}</div>`;
  const head = html`<div class="page-head"><div><h1>Guild admin</h1><div class="sub">Configure the site, classes, specs and Discord.</div></div></div>${tabs}`;
  if (section === 'specs') return specsSection(view, head);
  if (section === 'instances') return instancesSection(view, head, await loadChannels(true));
  if (section === 'activity') {
    const a = await api('/activity?limit=150');
    render(view, html`${head}<div class="card card-b stack" style="gap:12px">${a.map(activityRow)}</div>`);
    return;
  }
  return settingsSection(view, head, await loadChannels(true));
}

function settingsSection(view, head, channels) {
  const s = state.meta.settings;
  render(view, html`${head}
    <div class="grid g-2">
      <form class="card" id="sf">
        <div class="card-h"><h3 class="grow">Guild</h3></div>
        <div class="card-b form-grid">
          <label class="field full">Guild name<input name="guild_name" value="${s.guild_name}" required maxlength="60" /></label>
          <label class="field">Armory region<select name="region"><option value="us" ${s.region === 'us' ? 'selected' : ''}>US (Americas & Oceania)</option><option value="eu" ${s.region === 'eu' ? 'selected' : ''}>EU</option></select></label>
          <label class="field">New accounts<select name="registration">
            <option value="open" ${s.registration === 'open' ? 'selected' : ''}>Open: anyone can join as member</option>
            <option value="approval" ${s.registration === 'approval' ? 'selected' : ''}>Approval: admins approve each one</option>
            <option value="closed" ${s.registration === 'closed' ? 'selected' : ''}>Invite only: invite links work, open sign-up is off</option></select></label>
          <label class="field full">Default Discord channel${channelPicker('discord_channel_id', s.discord_channel_id, channels, 'None')}
            <span class="hint">Used when neither the raid nor its instance picks a channel. Set per-raid-type channels under Raid instances.</span></label>
          <div class="full"><button class="btn primary">${icon('check')}Save settings</button></div>
        </div>
      </form>
      <div class="stack" style="gap:18px">
        <div class="card"><div class="card-h"><h3 class="grow">Integrations</h3></div>
          <div class="card-b stack">
            <div class="row">${icon('link', 'role-ic')}<b>Forever armory lookups</b><span class="right badge ${state.meta.armory_enabled ? 'green' : 'amber'}"><span class="dot"></span>${state.meta.armory_enabled ? 'Connected' : 'Not configured'}</span></div>
            <div class="small dim">${state.meta.armory_enabled ? 'Characters are looked up on the Battle.net Profile API (profile-forever namespace).' : 'Set BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET in .env (free at develop.battle.net) to pull class, spec, level and guild automatically. Armory links work either way.'}</div>
            <div class="row" style="margin-top:6px"><span class="discord">${icon('discord', 'role-ic')}</span><b>Discord bot</b><span class="right badge ${state.meta.bot_enabled ? 'green' : 'amber'}"><span class="dot"></span>${state.meta.bot_enabled ? 'Enabled' : 'Not configured'}</span></div>
            <div class="small dim">${state.meta.bot_enabled ? 'Raid leaders can post raids to Discord; members sign up with buttons and slash commands.' : 'Set DISCORD_TOKEN, DISCORD_CLIENT_ID and BOT_API_TOKEN in .env and start the bot service. See the README.'}</div>
          </div></div>
        <div class="card"><div class="card-h"><h3 class="grow">Permission levels</h3></div>
          <div class="card-b stack small">
            <div><span class="badge gold">Guild Master</span> <span class="muted">Everything, including granting admin and transferring ownership.</span></div>
            <div><span class="badge red">Admin</span> <span class="muted">Members, roles, settings, classes & specs, all raids.</span></div>
            <div><span class="badge blue">Raid Leader</span> <span class="muted">Creates and manages every raid, roster and Discord post.</span></div>
            <div><span class="badge">Raid co-manager</span> <span class="muted">Any member, authorised on a single raid from its Managers tab.</span></div>
            <div><span class="badge">Member</span> <span class="muted">Own characters and signups.</span></div>
            <div><a href="/members" data-link>Manage member roles →</a></div>
          </div></div>
      </div>
    </div>`);
  const f = view.querySelector('#sf');
  f.onsubmit = async (e) => {
    e.preventDefault();
    const b = f.querySelector('button'); busy(b);
    try { await api('/settings', { method: 'PUT', body: formData(f) }); await loadMeta(); toast('Settings saved'); rerenderShell(); }
    catch (err) { toast(err.message, 'err'); busy(b, false); }
  };
}

async function specsSection(view, head) {
  const reload = async () => { await loadMeta(); specsSection(view, head); };
  const roleSelect = (cur, attrs = '') => html`<select ${attrs} style="width:auto;padding:5px 8px">${Object.entries(ROLE_META).map(([k, v]) => html`<option value="${k}" ${cur === k ? 'selected' : ''}>${v.label}</option>`)}</select>`;
  render(view, html`${head}
    <div class="row" style="margin-bottom:14px"><span class="muted small">Specs decide each signup's role (tank, healer, melee, ranged) and drive composition counts. Edit them to match WoW: Forever.</span>
      <button class="btn primary sm right" id="addclass">${icon('plus')}Add class</button></div>
    <div class="grid g-3">${state.meta.classes.map((c) => html`
      <div class="card" style="border-top:3px solid ${c.color}">
        <div class="card-h"><input type="color" value="${c.color}" data-color="${c.id}" style="width:38px;padding:2px;flex:none" title="Class colour" />
          <input value="${c.name}" data-cname="${c.id}" style="font-weight:700;color:${c.color}" />
          <button class="btn sm icon ghost" data-delclass="${c.id}" title="Delete class">${icon('trash')}</button></div>
        <div class="card-b stack" style="gap:8px">
          ${c.specs.map((s) => html`<div class="row" style="gap:6px">${roleIcon(s.role)}<input value="${s.name}" data-sname="${s.id}" style="padding:5px 8px" />${roleSelect(s.role, `data-srole="${s.id}"`)}
            <button class="btn sm icon ghost" data-delspec="${s.id}" title="Delete spec">${icon('x')}</button></div>`)}
          <div class="row" style="gap:6px"><input placeholder="New spec" data-newspec="${c.id}" style="padding:5px 8px" />${roleSelect('melee', `data-newrole="${c.id}"`)}<button class="btn sm icon" data-addspec="${c.id}">${icon('plus')}</button></div>
        </div></div>`)}</div>`);

  const patch = async (url, body) => { try { await api(url, { method: 'PATCH', body }); toast('Saved'); await loadMeta(); } catch (e) { toast(e.message, 'err'); } };
  view.querySelectorAll('[data-color]').forEach((i) => i.onchange = () => patch(`/classes/${i.dataset.color}`, { color: i.value }).then(reload));
  view.querySelectorAll('[data-cname]').forEach((i) => i.onchange = () => patch(`/classes/${i.dataset.cname}`, { name: i.value }));
  view.querySelectorAll('[data-sname]').forEach((i) => i.onchange = () => patch(`/specs/${i.dataset.sname}`, { name: i.value }));
  view.querySelectorAll('[data-srole]').forEach((i) => i.onchange = () => patch(`/specs/${i.dataset.srole}`, { role: i.value }).then(reload));
  view.querySelectorAll('[data-addspec]').forEach((b) => b.onclick = async () => {
    const id = b.dataset.addspec;
    const name = view.querySelector(`[data-newspec="${id}"]`).value.trim();
    if (!name) return;
    try { await api('/specs', { method: 'POST', body: { class_id: Number(id), name, role: view.querySelector(`[data-newrole="${id}"]`).value } }); toast('Spec added'); reload(); }
    catch (e) { toast(e.message, 'err'); }
  });
  view.querySelectorAll('[data-delspec]').forEach((b) => b.onclick = async () => {
    if (!(await confirmDialog('Delete spec?', 'Characters and signups using it will have no spec until updated.', { ok: 'Delete' }))) return;
    await api(`/specs/${b.dataset.delspec}`, { method: 'DELETE' }); reload();
  });
  view.querySelectorAll('[data-delclass]').forEach((b) => b.onclick = async () => {
    if (!(await confirmDialog('Delete class?', 'Its specs are deleted too, and characters of this class lose their class.', { ok: 'Delete' }))) return;
    await api(`/classes/${b.dataset.delclass}`, { method: 'DELETE' }); reload();
  });
  view.querySelector('#addclass').onclick = async () => {
    try { await api('/classes', { method: 'POST', body: { name: `New class ${state.meta.classes.length + 1}`, color: '#b0b8c8' } }); reload(); }
    catch (e) { toast(e.message, 'err'); }
  };
}

function instancesSection(view, head, channels) {
  const reload = async () => { await loadMeta(); instancesSection(view, head, channels); };
  render(view, html`${head}<div class="card"><div class="table-wrap"><table class="table">
    <thead><tr><th>Instance</th><th>Short name</th><th>Size</th>${state.meta.bot_enabled ? html`<th>Discord channel</th>` : ''}<th></th></tr></thead>
    <tbody>${state.meta.instances.map((i) => html`<tr data-iid="${i.id}">
      <td><input value="${i.name}" data-f="name" /></td><td><input value="${i.short || ''}" data-f="short" style="width:110px" /></td>
      <td><input type="number" min="5" max="40" value="${i.size}" data-f="size" style="width:90px" /></td>
      ${state.meta.bot_enabled ? html`<td class="chan-cell">${channelPicker('discord_channel_id', i.discord_channel_id, channels, 'Site default')}</td>` : ''}
      <td><button class="btn sm icon ghost" data-del="${i.id}">${icon('trash')}</button></td></tr>`)}
      <tr><td><input id="n-name" placeholder="New instance name" /></td><td><input id="n-short" placeholder="Short" style="width:110px" /></td>
        <td><input id="n-size" type="number" min="5" max="40" value="40" style="width:90px" /></td>${state.meta.bot_enabled ? html`<td></td>` : ''}<td><button class="btn sm primary" id="n-add">${icon('plus')}Add</button></td></tr>
    </tbody></table></div></div>`);
  view.querySelectorAll('.chan-cell [name=discord_channel_id]').forEach((el) => { el.dataset.f = 'discord_channel_id'; });
  view.querySelectorAll('tr[data-iid] input, tr[data-iid] select').forEach((inp) => inp.onchange = async () => {
    try { await api(`/instances/${inp.closest('tr').dataset.iid}`, { method: 'PATCH', body: { [inp.dataset.f]: inp.value } }); toast('Saved'); await loadMeta(); }
    catch (e) { toast(e.message, 'err'); }
  });
  view.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
    if (!(await confirmDialog('Delete instance?', 'Existing raids keep their title but lose the instance link.', { ok: 'Delete' }))) return;
    await api(`/instances/${b.dataset.del}`, { method: 'DELETE' }); reload();
  });
  view.querySelector('#n-add').onclick = async () => {
    try { await api('/instances', { method: 'POST', body: { name: view.querySelector('#n-name').value, short: view.querySelector('#n-short').value, size: view.querySelector('#n-size').value } }); toast('Instance added'); reload(); }
    catch (e) { toast(e.message, 'err'); }
  };
}
export { navigate };
