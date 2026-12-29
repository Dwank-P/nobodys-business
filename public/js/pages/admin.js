import { state, api, can, loadMeta } from '../store.js';
import { html, render, icon, roleIcon, ROLE_META, toast, confirmDialog, formData, busy, copyText, relTime, modal } from '../ui.js';
import { activityRow } from './dashboard.js';
import { openChannelSetup } from '../discord-setup.js';
import { SR_REMIND, loadChannels, channelPicker, channelField, bindChannelRefresh, postWhenField, bindPostWhen, readPostWhen } from '../components.js';
import { navigate, rerenderShell } from '../app.js';

export async function adminPage(view, section = 'settings') {
  if (!can('admin')) {
    render(view, html`<div class="card empty">${icon('lock')}<h3>Admins only</h3><p>Ask the site owner or an admin for access.</p></div>`);
    return;
  }
  const tabs = html`<div class="tabs">${[['settings', 'Settings'], ['discord', 'Discord'], ['data', 'Game data'], ['specs', 'Classes & specs'], ['instances', 'Raid instances'], ['activity', 'Activity log'], ['aifeedback', `AI feedback${state.meta.settings.agent_feedback_open ? ` (${state.meta.settings.agent_feedback_open})` : ''}`], ...(state.me.role === 'owner' ? [['backups', 'Backups']] : [])].map(([k, l]) =>
    html`<a href="/admin${k === 'settings' ? '' : `/${k}`}" data-link class="${section === k ? 'on' : ''}">${l}</a>`)}</div>`;
  const head = html`<div class="page-head"><div><h1>Guild admin</h1><div class="sub">Configure the site, classes, specs and Discord.</div></div>${state.me.role === 'owner' ? html`<div class="actions"><a class="btn sm" href="/setup" data-link>${icon('bolt')}Setup guide</a></div>` : ''}</div>${tabs}`;
  if (section === 'discord') return discordSection(view, head);
  if (section === 'data') return dataSection(view, head);
  if (section === 'specs') return specsSection(view, head);
  if (section === 'instances') return instancesSection(view, head, await loadChannels(true));
  if (section === 'backups') return backupsSection(view, head);
  if (section === 'aifeedback') return feedbackSection(view, head);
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
        <div class="card-h"><h3 class="grow">Site & guild</h3></div>
        <div class="card-b form-grid">
          <label class="field full">Site name<input name="guild_name" value="${s.guild_name}" required maxlength="60" /><span class="hint">Shown in the sidebar, sign-in page, browser tab and Discord posts.</span></label>
          <label class="field full">Tagline<input name="site_tagline" value="${s.site_tagline ?? 'WoW Forever raids'}" maxlength="60" placeholder="Shown under the name (leave empty for none)" /></label>
          <div class="field full">Logo
            <div class="logo-edit"><img id="logoprev" src="${s.logo_url || '/img/logo.svg'}" alt="" />
              <label class="btn sm">${icon('upload')}Upload logo<input type="file" id="logofile" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden /></label>
              ${s.logo_url && s.logo_url !== '/img/logo.svg' ? html`<button type="button" class="btn sm ghost" id="logoreset">Use the default</button>` : ''}
              <span class="hint">Any size PNG, JPG, WebP or SVG. It's shrunk automatically: up to 256px for the logo and 64px for the browser tab icon. A square image looks best.</span></div></div>
          <label class="field">Guild time zone<input name="timezone" list="tzlist" value="${s.timezone || 'UTC'}" placeholder="e.g. Australia/Sydney" />
            <datalist id="tzlist">${(Intl.supportedValuesOf?.('timeZone') || []).map((z) => html`<option value="${z}"></option>`)}</datalist>
            <span class="hint">Used when the site, the bot and AI agents speak in local time. Your browser is on ${Intl.DateTimeFormat().resolvedOptions().timeZone}.</span></label>
          <label class="field">Armory region<select name="region"><option value="us" ${s.region === 'us' ? 'selected' : ''}>US (Americas & Oceania)</option><option value="eu" ${s.region === 'eu' ? 'selected' : ''}>EU</option></select></label>
          <label class="field">New accounts<select name="registration">
            <option value="open" ${s.registration === 'open' ? 'selected' : ''}>Open: anyone can join as member</option>
            <option value="approval" ${s.registration === 'approval' ? 'selected' : ''}>Approval: admins approve each one</option>
            <option value="closed" ${s.registration === 'closed' ? 'selected' : ''}>Invite only: invite links work, open sign-up is off</option></select></label>
          <label class="field full">Default Discord channel${channelField('discord_channel_id', s.discord_channel_id, channels, 'None')}
            <span class="hint">Used when neither the raid nor its instance picks a channel. Set per-raid-type channels under Raid instances.</span></label>
          <label class="field full">When new raids post their signups${postWhenField(s.post_before_hours ?? null)}
            <span class="hint">The default for new raids; each raid can change it. Posting later keeps the channel tidy when raids are scheduled weeks ahead.</span></label>
          <div class="full"><button class="btn primary">${icon('check')}Save settings</button></div>
        </div>
      </form>
      <div class="stack" style="gap:18px">
        <div class="card"><div class="card-h"><h3 class="grow">Integrations</h3></div>
          <div class="card-b stack">
            <div class="row">${icon('link', 'role-ic')}<b>Forever armory lookups</b><span class="right badge ${state.meta.armory_enabled ? 'green' : 'amber'}"><span class="dot"></span>${state.meta.armory_enabled ? 'Connected' : 'Not configured'}</span></div>
            <div class="small dim">${state.meta.armory_enabled ? 'Characters are looked up on the Battle.net Profile API (profile-forever namespace).' : 'Set BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET in .env (free at develop.battle.net) to pull class, spec, level and guild automatically. Armory links work either way.'}</div>
            <div class="row" style="margin-top:6px"><span class="discord">${icon('discord', 'role-ic')}</span><b>Discord bot</b><span class="right badge ${state.meta.bot_enabled ? 'green' : 'amber'}"><span class="dot"></span>${state.meta.bot_enabled ? 'Enabled' : 'Not configured'}</span></div>
            <div class="small dim">${state.meta.bot_enabled ? 'Raid leaders can post raids to Discord; members sign up with buttons and slash commands.' : 'Paste one bot token to turn it on.'} <a href="/admin/discord" data-link>Discord settings →</a></div>
          </div></div>
        ${state.me.role === 'owner' ? html`<div class="card" id="aicard"><div class="card-h"><h3 class="grow">AI agents</h3></div><div class="card-b small muted">Loading…</div></div>` : ''}
        <div class="card"><div class="card-h"><h3 class="grow">Attendance</h3></div>
          <div class="card-b stack" style="gap:10px">
            <div class="form-grid">
              <label class="field">Late after<select id="at-late">${[0, 5, 10, 15, 20, 30].map((n) => html`<option value="${n}" ${Number(s.attendance_late_min ?? 10) === n ? 'selected' : ''}>${n} min</option>`)}</select><span class="hint">Joined this long after the start</span></label>
              <label class="field">Left early if gone<select id="at-left">${[10, 20, 30, 45, 60].map((n) => html`<option value="${n}" ${Number(s.attendance_left_min ?? 20) === n ? 'selected' : ''}>${n} min</option>`)}</select><span class="hint">Before the end of the raid</span></label>
              <label class="field">Stats cover the last<select id="at-weeks">${[4, 6, 8, 12, 26].map((n) => html`<option value="${n}" ${Number(s.attendance_weeks ?? 8) === n ? 'selected' : ''}>${n} weeks</option>`)}</select></label>
            </div>
            <div class="row"><button class="btn sm" id="at-save">Save</button><span class="small dim">Members see only their own attendance; raid leaders see everyone's.</span></div>
          </div></div>
        <div class="card"><div class="card-h"><h3 class="grow">Raid readiness</h3></div>
          <div class="card-b stack" style="gap:8px">
            <div class="small muted">Before a raid, signed-up characters are checked on the armory. Raid managers see the results on the raid's Readiness tab.</div>
            ${(() => { const r = s.readiness || {}; const cb = (id, on, label) => html`<label class="row" style="gap:8px"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} />${label}</label>`;
              return html`${cb('rd-empty', r.empty, 'Empty gear slots')}${cb('rd-ench', r.enchants, 'Missing enchants: cloak, chest, wrists, hands, feet, weapon, shield')}${cb('rd-ench2', r.enchants_extra, 'Also head, legs and shoulders')}${cb('rd-level', r.level, 'Below level 60')}
                ${cb('rd-off', r.officers, 'List problems for raid leaders in the addon, with a button to whisper the player')}
                <div class="row" style="gap:8px;flex-wrap:wrap">${cb('rd-dm', r.dm, 'Bot messages players with problems')}<select id="rd-hours" style="width:auto">${[2, 6, 12, 24, 48, 72].map((h) => html`<option value="${h}" ${Number(r.dm_hours) === h ? 'selected' : ''}>${h} hours before</option>`)}</select></div>`; })()}
            <div class="row"><button class="btn sm" id="rd-save">Save</button></div>
          </div></div>
        <div class="card" id="lootcard"><div class="card-h"><h3 class="grow">Loot, upgrades & loot council</h3></div>
          <div class="card-b stack" style="gap:12px">
            <div class="form-grid">
              <label class="field">Loot rules for raids<select id="lt-mode">${[['roll', 'Rolls: main spec over off spec'], ['softres', 'Soft reserve, then rolls'], ['council', 'Loot council'], ['dkp', 'DKP bidding']].map(([k, l]) => html`<option value="${k}" ${(s.loot_default || 'roll') === k ? 'selected' : ''}>${l}</option>`)}</select><span class="hint">Each raid can choose its own.</span></label>
              <label class="field">Soft reserves each<select id="lt-sr">${[1, 2, 3].map((n) => html`<option value="${n}" ${Number(s.sr_default || 1) === n ? 'selected' : ''}>${n}</option>`)}</select></label>
            </div>
            <label class="field">Who sees everyone's sim upgrades<select id="sv-role">
              <option value="raid_leader" ${(s.sims_view_role || 'raid_leader') === 'raid_leader' ? 'selected' : ''}>Raid leaders and up</option>
              <option value="admin" ${s.sims_view_role === 'admin' ? 'selected' : ''}>Admins and up</option>
              <option value="member" ${s.sims_view_role === 'member' ? 'selected' : ''}>Everyone</option></select>
              <span class="hint">Everyone else sees only their own, on the site and in the addon. Members picked below see everyone's too.</span></label>
            <div class="field">Also allowed to see everyone's upgrades<div id="sv-approved" class="member-pick"></div></div>
            <div class="field">Loot council<div id="lc-members" class="member-pick"></div><span class="hint">Decide loot on raids that use loot council, and see everyone's upgrades.</span></div>
            <div class="row"><button class="btn sm" id="lc-save">Save</button></div>
          </div></div>
        <div class="card" id="guildcard"><div class="card-h"><h3 class="grow">Guild roster from the armory</h3></div><div class="card-b small muted">Loading…</div></div>
        <div class="card" id="simcard"><div class="card-h"><h3 class="grow">Sims (WoWSims Forever)</h3><span class="badge" id="simstate">…</span></div>
          <div class="card-b stack" style="gap:10px">
            <label class="field">Sims tab
              <select id="simmode">
                <option value="builtin">Built in: runs on this server, updates itself</option>
                <option value="link">Link to wowsims.com (runs in each player's browser)</option>
                <option value="off">Off</option>
              </select></label>
            <div class="small dim" id="simnote"></div>
            <div class="row"><button class="btn sm" id="simupd">${icon('refresh')}Check for update</button></div>
          </div></div>
        <div class="card"><div class="card-h"><h3 class="grow">Permission levels</h3></div>
          <div class="card-b stack small">
            <div><span class="badge gold">Site Owner</span> <span class="muted">Everything, including granting admin and transferring ownership.</span></div>
            <div><span class="badge red">Admin</span> <span class="muted">Members, roles, settings, classes & specs, all raids.</span></div>
            <div><span class="badge blue">Raid Leader</span> <span class="muted">Creates and manages every raid, roster and Discord post.</span></div>
            <div><span class="badge">Raid co-manager</span> <span class="muted">Any member, authorised on a single raid from its Managers tab.</span></div>
            <div><span class="badge">Member</span> <span class="muted">Own characters and signups.</span></div>
            <div><a href="/members" data-link>Manage member roles →</a></div>
          </div></div>
      </div>
    </div>`);
  // member pickers: search, then tick
  (async () => {
    const users = (await api('/users').catch(() => [])).filter((u) => u.role !== 'pending' && u.role !== 'pug');
    const picker = (el, chosen) => {
      const sel = new Set(chosen.map(Number));
      const draw = (q = '') => {
        const list = users.filter((u) => sel.has(u.id) || !q || u.display_name.toLowerCase().includes(q.toLowerCase())).slice(0, 60);
        el.innerHTML = html`<input class="mp-q" placeholder="Search members" value="${q}" />
          <div class="mp-list">${list.map((u) => html`<label class="row" style="gap:6px"><input type="checkbox" value="${u.id}" ${sel.has(u.id) ? 'checked' : ''} />${u.display_name}</label>`)}</div>`.s;
        const qi = el.querySelector('.mp-q'); qi.oninput = () => { draw(qi.value); const n = el.querySelector('.mp-q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); };
        el.querySelectorAll('input[type=checkbox]').forEach((c) => c.onchange = () => { if (c.checked) sel.add(Number(c.value)); else sel.delete(Number(c.value)); });
      };
      draw();
      return () => [...sel];
    };
    const approved = picker(view.querySelector('#sv-approved'), s.sims_approved || []);
    const council = picker(view.querySelector('#lc-members'), s.loot_council || []);
    view.querySelector('#lc-save').onclick = async (e) => {
      busy(e.currentTarget);
      try { await api('/settings', { method: 'PUT', body: { loot_default: view.querySelector('#lt-mode').value, sr_default: view.querySelector('#lt-sr').value, sims_view_role: view.querySelector('#sv-role').value, sims_approved: approved(), loot_council: council() } }); await loadMeta(); toast('Saved. Export the raid again for the addon.'); }
      catch (err) { toast(err.message, 'err'); }
      busy(e.currentTarget, false);
    };
  })();
  view.querySelector('#rd-save').onclick = async (e) => {
    busy(e.currentTarget);
    const v = (id) => (view.querySelector(id).checked ? '1' : '0');
    try { await api('/settings', { method: 'PUT', body: { ready_empty: v('#rd-empty'), ready_enchants: v('#rd-ench'), ready_enchants_extra: v('#rd-ench2'), ready_level: v('#rd-level'), ready_officers: v('#rd-off'), ready_dm: v('#rd-dm'), ready_dm_hours: view.querySelector('#rd-hours').value } }); await loadMeta(); toast('Saved'); }
    catch (err) { toast(err.message, 'err'); }
    busy(e.currentTarget, false);
  };
  view.querySelector('#at-save').onclick = async (e) => {
    busy(e.currentTarget);
    try { await api('/settings', { method: 'PUT', body: { attendance_late_min: view.querySelector('#at-late').value, attendance_left_min: view.querySelector('#at-left').value, attendance_weeks: view.querySelector('#at-weeks').value } }); await loadMeta(); toast('Saved'); }
    catch (err) { toast(err.message, 'err'); }
    busy(e.currentTarget, false);
  };
  const simDraw = (i) => {
    const sel = view.querySelector('#simmode');
    if (!sel) return;
    sel.value = i.mode;
    const label = { running: ['green', `Running ${i.version || ''}`], downloading: ['amber', 'Downloading…'], starting: ['amber', 'Starting…'], error: ['red', 'Problem'], off: ['', 'Off'] }[i.state] || ['', i.state];
    const b = view.querySelector('#simstate'); b.className = `badge ${i.mode === 'builtin' ? label[0] : ''}`; b.textContent = i.mode === 'builtin' ? label[1] : i.mode === 'link' ? 'Linked' : 'Off';
    view.querySelector('#simnote').textContent = i.mode === 'builtin'
      ? `${i.error ? `${i.error} ` : ''}Sims run on your server's CPU. Checks GitHub for a new release every few hours${i.checked_at ? `; last checked ${new Date(i.checked_at).toLocaleString()}` : ''}.`
      : i.mode === 'link' ? 'Nothing is downloaded. The Sims tab sends people to wowsims.com, where sims run in their own browser.' : 'The Sims tab is hidden.';
    view.querySelector('#simupd').style.display = i.mode === 'builtin' ? '' : 'none';
  };
  api('/admin/sims').then(simDraw).catch(() => {});
  view.querySelector('#simmode').onchange = async (e) => {
    try { simDraw(await api('/admin/sims', { method: 'PUT', body: { mode: e.target.value } })); await loadMeta(); rerenderShell(); }
    catch (err) { toast(err.message, 'err'); }
  };
  view.querySelector('#simupd').onclick = async (e) => {
    busy(e.currentTarget);
    try { simDraw(await api('/admin/sims/update', { method: 'POST', body: {} })); toast('Checked for updates'); } catch (err) { toast(err.message, 'err'); }
    busy(e.currentTarget, false);
  };
  bindChannelRefresh(view);
  bindPostWhen(view);
  guildRosterCard(view.querySelector('#guildcard'));
  aiCard(view.querySelector('#aicard'));
  const setLogo = async (body) => {
    try { await api('/site-logo', { method: 'PUT', body }); await loadMeta(); toast(body.remove ? 'Default logo restored' : 'Logo updated'); rerenderShell(); settingsSection(view, head, channels); }
    catch (err) { toast(err.message, 'err'); }
  };
  view.querySelector('#logofile').onchange = async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) return toast('That file is over 25 MB; pick a smaller one', 'err');
    try {
      const { logo, icon } = await shrinkLogo(file);
      await setLogo({ data: logo, icon });
    } catch (err) { toast(err.message || 'Could not read that image', 'err'); }
  };
  view.querySelector('#logoreset')?.addEventListener('click', () => setLogo({ remove: true }));
  const f = view.querySelector('#sf');
  f.onsubmit = async (e) => {
    e.preventDefault();
    const b = f.querySelector('button'); busy(b);
    const body = formData(f); const pw = readPostWhen(f); body.post_before_hours = pw == null ? '' : String(pw);
    try { await api('/settings', { method: 'PUT', body }); await loadMeta(); toast('Settings saved'); rerenderShell(); }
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
      ${state.meta.bot_enabled ? html`<td class="chan-cell">${channelField('discord_channel_id', i.discord_channel_id, channels, 'Site default')}</td>` : ''}
      <td><button class="btn sm icon ghost" data-del="${i.id}">${icon('trash')}</button></td></tr>`)}
      <tr><td><input id="n-name" placeholder="New instance name" /></td><td><input id="n-short" placeholder="Short" style="width:110px" /></td>
        <td><input id="n-size" type="number" min="5" max="40" value="40" style="width:90px" /></td>${state.meta.bot_enabled ? html`<td></td>` : ''}<td><button class="btn sm primary" id="n-add">${icon('plus')}Add</button></td></tr>
    </tbody></table></div></div>`);
  view.querySelectorAll('.chan-cell [name=discord_channel_id]').forEach((el) => { el.dataset.f = 'discord_channel_id'; });
  view.querySelectorAll('tr[data-iid] input, tr[data-iid] select').forEach((inp) => inp.onchange = async () => {
    try { await api(`/instances/${inp.closest('tr').dataset.iid}`, { method: 'PATCH', body: { [inp.dataset.f]: inp.value } }); toast('Saved'); await loadMeta(); }
    catch (e) { toast(e.message, 'err'); }
  });
  bindChannelRefresh(view);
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

// ---------------- Discord ----------------
const STATE_BADGE = {
  online: ['green', 'Online'], starting: ['amber', 'Connecting…'], reconnecting: ['amber', 'Reconnecting…'], error: ['red', 'Not connected'], off: ['', 'Not set up'],
};

async function discordSection(view, head) {
  let d = await api('/admin/discord');
  let poll;
  const draw = () => {
    const st = d.status || { state: 'off' };
    const [badge, label] = STATE_BADGE[st.state] || STATE_BADGE.off;
    const servers = st.guilds || [];
    const groups = new Map();
    for (const c of d.channels) { const k = c.category || 'No category'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c); }
    const step = (n, done, title, body) => html`<div class="setup-step ${done ? 'done' : ''}"><div class="num">${done ? icon('check') : n}</div><div style="flex:1;min-width:0"><b>${title}</b><div class="small muted" style="margin-top:4px">${body}</div></div></div>`;
    render(view, html`${head}
      <div class="grid g-2">
        <div class="stack" style="gap:18px">
          <div class="card">
            <div class="card-h"><span class="discord">${icon('discord', 'role-ic')}</span><h3 class="grow">Discord bot</h3><span class="badge ${badge}"><span class="dot"></span>${label}</span></div>
            <div class="card-b stack" style="gap:12px">
              ${st.state === 'online' ? html`<div class="row"><b>${st.tag}</b><span class="small dim">is connected</span></div>
                <div class="small muted">${servers.length ? html`In ${servers.length === 1 ? 'server' : 'servers'}: <b>${servers.map((g) => g.name).join(', ')}</b>` : 'Not in any server yet. Use the invite button.'}</div>` : ''}
              ${st.error ? html`<div class="small" style="color:var(--red)">${icon('alert', 'role-ic')} ${st.error}</div>` : ''}
              ${step(1, d.token_set, 'Create a Discord application', html`Open the <a href="https://discord.com/developers/applications" target="_blank" rel="noopener">Discord Developer Portal</a>, click <b>New Application</b> and name it (e.g. "${state.meta.settings.guild_name}"). Discord only allows this step by hand.`)}
              ${step(2, d.token_set, 'Paste the bot token', html`In your app, open <b>Bot</b> → <b>Reset Token</b> → copy it.
                ${d.token_source === 'env' ? html`<div class="hint" style="margin-top:6px">Set by the server's DISCORD_TOKEN variable (${d.token_hint}).</div>`
                  : html`<div class="row" style="margin-top:8px"><input type="password" id="tok" placeholder="${d.token_set ? `Saved (${d.token_hint}). Paste a new one to replace it` : 'Bot token'}" autocomplete="off" style="flex:1" />
                    <button class="btn primary" id="savetok">Save</button>${d.token_set ? html`<button class="btn ghost" id="rmtok" title="Remove token">${icon('trash')}</button>` : ''}</div>`}`)}
              ${step(3, servers.length > 0, 'Add the bot to your server', html`${d.invite_url ? html`<a class="btn discord-btn" style="height:36px;margin-top:8px;display:inline-flex" href="${d.invite_url}" target="_blank" rel="noopener">${icon('discord')}Add bot to server</a>
                <div class="hint" style="margin-top:6px">Pick your server and Authorise. Besides posting, it asks for Manage Channels and Manage Roles (so it can set up its own channels below), Manage Messages (to keep #recipe-search tidy) and private threads (for crafting requests). Already added before this? Open the link again to give it the new permissions.</div>` : 'Available once the token is saved.'}`)}
              ${st.state === 'error' || st.state === 'reconnecting' ? html`<button class="btn sm" id="restart">${icon('refresh')}Retry connection</button>` : ''}
            </div>
          </div>

          <div class="card">
            <div class="card-h"><h3 class="grow">Sign in with Discord</h3><span class="badge ${d.login_enabled ? 'green' : ''}">${d.login_enabled ? 'On' : 'Off'}</span></div>
            <div class="card-b stack" style="gap:10px">
              <div class="small muted">Optional. Lets members log in with Discord instead of a password. In your app open <b>OAuth2</b>:</div>
              <div class="small"><b>1.</b> Under <b>Redirects</b>, add this URL and save:</div>
              <div class="row"><code class="copy-code">${d.redirect_url}</code><button class="btn sm" id="cpredir">${icon('copy')}Copy</button></div>
              <div class="small"><b>2.</b> Copy the <b>Client Secret</b> (Reset Secret) and paste it here:</div>
              ${d.secret_source === 'env' ? html`<div class="hint">Set by the server's DISCORD_CLIENT_SECRET variable.</div>`
                : html`<div class="row"><input type="password" id="sec" placeholder="${d.secret_set ? 'Saved. Paste a new one to replace it' : 'Client secret'}" autocomplete="off" style="flex:1" />
                  <button class="btn" id="savesec">Save</button>${d.secret_set ? html`<button class="btn ghost" id="rmsec" title="Remove">${icon('trash')}</button>` : ''}</div>`}
              ${!d.token_set ? html`<div class="hint">Save the bot token first. The client ID is read from it.</div>` : ''}
            </div>
          </div>
        </div>

        ${st.state === 'online' && servers.length ? html`<div class="card" id="autosetup">
          <div class="card-h"><h3 class="grow">Set up channels for me</h3></div>
          <div class="card-b stack" style="gap:10px">
            <div class="small muted">The bot creates categories and channels in <b>${servers[0].name}</b> with the right permissions, and the site starts using them. You choose the names.</div>
            <ul class="setup-list small"><li><b>Crafting</b> category: a <b>#search</b> channel for /search and a read-only <b>#requests</b> channel for private request threads.</li>
              <li><b>Sign ups</b> category: channels you name, e.g. one per raid, each posting that raid's signups.</li></ul>
            <div class="row"><button class="btn primary" id="as-go">${icon('bolt')}Set up channels…</button><span class="small dim grow" id="as-out"></span></div>
          </div></div>` : ''}

        ${(() => { const S = state.meta.settings; return html`<div class="card" id="welcomecard">
          <div class="card-h"><h3 class="grow">New members & notifications</h3></div>
          <div class="card-b stack" style="gap:12px">
            ${st.members_intent_missing ? html`<div class="badge red" style="white-space:normal">Welcome messages need <b>Server Members Intent</b>: Discord Developer Portal → your app → Bot → Privileged Gateway Intents. Switch it on, save, then press Restart bot.</div>` : ''}
            <label class="row" style="gap:8px"><input type="checkbox" id="w-on" ${S.welcome_enabled === '1' ? 'checked' : ''} /><b>Welcome new members by DM</b></label>
            <label class="field">Message<textarea id="w-msg" rows="3" maxlength="1500">${S.welcome_message || 'Welcome to the {server} server, {name}!'}</textarea>
              <span class="hint">{name} = their Discord name, {server} = the server, {guild} = guild name, {site} = the website. A line about /help is added at the end.</span></label>
            <label class="row" style="gap:8px"><input type="checkbox" id="w-main" ${S.welcome_ask_main !== '0' ? 'checked' : ''} />Ask for their main character (looked up on the armory, they confirm, then it's linked to them, even before they use the site)</label>
            <div class="row" style="gap:8px;flex-wrap:wrap"><label class="row" style="gap:8px"><input type="checkbox" id="w-nick" ${S.welcome_rename === '1' ? 'checked' : ''} />Set server nicknames to members' main character</label>
              <button class="btn sm" id="w-renameall" ${S.welcome_rename === '1' ? '' : 'disabled'} title="Everyone on the site with Discord linked and a main">Rename everyone now</button></div>
            <div class="small dim" style="margin-top:-6px">Happens when someone sets or changes their main (site, /character add or the welcome DM) and when someone already on the site joins. Needs Manage Nicknames and the bot's role above theirs; Discord never lets bots rename the server owner.</div>
            <label class="row" style="gap:8px"><input type="checkbox" id="w-new" ${S.welcome_only_new !== '0' ? 'checked' : ''} />Skip people already on the site</label>
            <label class="field">If someone's DMs are closed, message them in a private thread in
              <select id="w-chan"><option value="">Nowhere (they don't get it)</option>${d.channels.map((c) => html`<option value="${c.id}" ${S.welcome_channel_id === c.id ? 'selected' : ''} ${c.can_thread ? '' : 'disabled'}># ${c.name}</option>`)}</select>
              <span class="hint">Only that person and the bot can see the thread. Used for the welcome, raid reminders, soft reserve nudges and other messages from the bot. They need to be able to see the channel.</span></label>
            <div class="row" style="gap:8px"><button class="btn primary" id="w-save">Save</button><button class="btn" id="w-test" title="The bot sends you the welcome as a new member would get it">Send me a test</button></div>
            <hr style="border:0;border-top:1px solid var(--line);margin:4px 0" />
            <label class="row" style="gap:8px"><input type="checkbox" id="n-on" ${S.raid_notify_enabled === '1' ? 'checked' : ''} /><b>Raid notifications</b></label>
            <div class="small muted">The first time someone signs up for a repeating raid, they're asked if they'd like a DM when the next one opens (Yes / Not now / Don't ask again). Members manage this on their profile.</div>
            <hr style="border:0;border-top:1px solid var(--line);margin:4px 0" />
            <label class="field"><b>Raid reminders</b><select id="rm-def">${[[0, 'Off'], [15, '15 min before'], [30, '30 min before'], [60, '1 hour before'], [120, '2 hours before'], [360, '6 hours before'], [1440, '1 day before']].map(([m, l]) => html`<option value="${m}" ${Number(S.remind_default_min ?? 60) === m ? 'selected' : ''}>${l}</option>`)}</select>
              <span class="hint">The bot DMs everyone signed up, with Running late and Can't make it buttons. Each raid can change this in its settings.</span></label>
            <label class="field"><b>Soft reserve reminders</b><select id="srm-def">${SR_REMIND.map(([m, l]) => html`<option value="${m}" ${Number(S.sr_remind_default_min || 0) === m ? 'selected' : ''}>${m ? l : 'Off'}</option>`)}</select>
              <span class="hint">For soft reserve raids, the bot DMs anyone signed up who hasn't picked all their reserves, with a Soft reserve button. Each raid can change this in its settings.</span></label>
          </div></div>`; })()}

        <div class="card">
          <div class="card-h"><h3 class="grow">Channels</h3><span class="small dim">${d.channels.length} text channels</span>${st.state === 'online' ? html`<button class="btn sm" id="chanrefresh" title="Re-read channels and roles from Discord now">${icon('refresh')}Refresh from Discord</button>` : ''}</div>
          <div class="card-b stack" style="gap:12px">
            ${!d.channels.length ? html`<div class="small muted">${st.state === 'online' ? 'Add the bot to your server and its channels show up here.' : 'Channels appear once the bot is connected.'}</div>` : html`
              <div class="small muted">Ticked channels appear in the raid, instance and default channel dropdowns. Untick chat or officer channels to keep them out.</div>
              ${[...groups.entries()].map(([g, list]) => html`<div><div class="pool-section" style="padding:0 0 6px">${g}</div>
                ${list.map((c) => html`<label class="chan-row"><input type="checkbox" data-chan="${c.id}" ${c.hidden ? '' : 'checked'} />
                  <span class="grow"># ${c.name}</span>
                  ${c.can_post ? html`<span class="badge green">Bot can post</span>` : c.can_thread ? html`<span class="badge green" title="Read-only for the bot, but it can open private threads: fine for crafting requests">Threads only</span>` : html`<span class="badge red" title="In Discord: channel settings → Permissions → add the bot's role with View Channel, Send Messages, Embed Links and Read Message History">No access</span>`}
                </label>`)}</div>`)}
              ${d.channels.some((c) => !c.can_post && !c.can_thread && !c.hidden) ? html`<div class="hint">For “No access” channels: in Discord, open the channel's settings → Permissions → add the bot's role and allow View Channel, Send Messages, Embed Links and Read Message History. The list updates by itself within a few seconds (and every 2 minutes), or press Refresh from Discord.</div>` : ''}
              ${d.skipped_channels?.length ? html`<div class="hint">Not usable here (the bot can't post or open threads in these kinds of channel): ${d.skipped_channels.map((c) => `#${c.name} (${c.kind})`).join(', ')}. For crafting requests or recipe search, use a normal text channel.</div>` : ''}
              ${(d.bot_perms || []).some((p) => p.missing.length) ? html`<div class="hint" style="color:var(--amber, #f0ad4e)">The bot's role in ${d.bot_perms.filter((p) => p.missing.length).map((p) => p.guild).join(', ')} is missing: ${[...new Set(d.bot_perms.flatMap((p) => p.missing))].join(', ')}. Open the invite link again to grant them.</div>` : ''}
              <label class="field">Default raid channel
                <select id="defchan"><option value="">None</option>${d.channels.filter((c) => !c.hidden).map((c) => html`<option value="${c.id}" ${d.default_channel_id === c.id ? 'selected' : ''} ${c.can_post ? '' : 'disabled'}># ${c.name}</option>`)}</select>
                <span class="hint">Used when a raid and its instance don't pick one. Per-raid-type channels are under Raid instances.</span></label>
              <label class="field">Crafting requests channel
                <select id="craftchan"><option value="">Off</option>${d.channels.map((c) => html`<option value="${c.id}" ${state.meta.settings.craft_channel_id === c.id ? 'selected' : ''} ${c.can_thread || state.meta.settings.craft_channel_id === c.id ? '' : 'disabled'}># ${c.name}${c.can_thread ? '' : ' (bot can\'t make private threads here)'}</option>`)}</select>
                <span class="hint">When someone presses Request on the Crafting page, the bot opens a private thread here with them and the crafter. Use a normal text channel (not a forum). The bot's role needs View Channel, Create Private Threads and Send Messages in Threads there; it doesn't need Send Messages. Channel missing? The bot can't see it. Press Refresh from Discord after changing permissions.</span></label>
              <label class="field">Recipe search channel
                <select id="recipechan"><option value="">Off</option>${d.channels.map((c) => html`<option value="${c.id}" ${state.meta.settings.recipe_channel_id === c.id ? 'selected' : ''}># ${c.name}</option>`)}</select>
                <span class="hint">The bot pins a how-to for <b>/search</b> here and removes anything else people type, so it stays a clean place to look up crafters. /search works in any channel too. The bot needs Manage Messages here to tidy up.</span></label>`}
          </div>
        </div>
      </div>
      ${accessCard(d)}`);

    const q = (sel) => view.querySelector(sel);
    bindAccess(view, d, async () => { await loadMeta(); await reload(); });
    const save = async (body, btn, msg) => {
      busy(btn);
      try { d = { ...d, ...(await api('/admin/discord', { method: 'PUT', body })) }; toast(msg); await loadMeta(); await reload(); }
      catch (e) { toast(e.message, 'err'); busy(btn, false); }
    };
    q('#savetok')?.addEventListener('click', (e) => { const v = q('#tok').value.trim(); if (!v) return toast('Paste the bot token first', 'err'); save({ token: v }, e.currentTarget, 'Token saved, connecting…'); });
    q('#rmtok')?.addEventListener('click', async (e) => { if (await confirmDialog('Remove the bot token?', 'The bot disconnects and raid posts stop updating.', { ok: 'Remove' })) save({ remove_token: true }, e.currentTarget, 'Bot disconnected'); });
    q('#savesec')?.addEventListener('click', (e) => { const v = q('#sec').value.trim(); if (!v) return toast('Paste the client secret first', 'err'); save({ client_secret: v }, e.currentTarget, 'Sign in with Discord is on'); });
    q('#rmsec')?.addEventListener('click', (e) => save({ remove_secret: true }, e.currentTarget, 'Sign in with Discord turned off'));
    q('#cpredir')?.addEventListener('click', () => copyText(d.redirect_url));
    q('#restart')?.addEventListener('click', async (e) => { busy(e.currentTarget); d = { ...d, ...(await api('/admin/discord/restart', { method: 'POST', body: {} })) }; setTimeout(reload, 2500); });
    view.querySelectorAll('[data-chan]').forEach((cb) => cb.onchange = async () => {
      const hidden = [...view.querySelectorAll('[data-chan]')].filter((x) => !x.checked).map((x) => x.dataset.chan);
      await api('/admin/discord/channels', { method: 'PUT', body: { hidden } }).catch((err) => toast(err.message, 'err'));
      await loadChannels(true); reload();
    });
    q('#chanrefresh')?.addEventListener('click', async (e) => {
      busy(e.currentTarget);
      try { await api('/discord/channels/refresh', { method: 'POST', body: {} }); await loadChannels(true); toast('Channels and roles refreshed'); }
      catch (err) { toast(err.message, 'err'); }
      reload();
    });
    const saveWelcome = async (extra = {}) => {
      await api('/settings', { method: 'PUT', body: {
        welcome_enabled: q('#w-on').checked ? '1' : '0', welcome_message: q('#w-msg').value, welcome_ask_main: q('#w-main').checked ? '1' : '0',
        welcome_rename: q('#w-nick').checked ? '1' : '0', welcome_only_new: q('#w-new').checked ? '1' : '0', welcome_channel_id: q('#w-chan').value,
        raid_notify_enabled: q('#n-on').checked ? '1' : '0', remind_default_min: q('#rm-def').value, sr_remind_default_min: q('#srm-def').value, ...extra } });
      await loadMeta();
    };
    q('#w-save')?.addEventListener('click', async (e) => {
      busy(e.currentTarget);
      try { await saveWelcome(); toast('Saved'); } catch (err) { toast(err.message, 'err'); }
      busy(e.currentTarget, false);
    });
    q('#n-on')?.addEventListener('change', async () => { try { await saveWelcome(); toast('Saved'); } catch (err) { toast(err.message, 'err'); } });
    q('#rm-def')?.addEventListener('change', async () => { try { await saveWelcome(); toast('Saved'); } catch (err) { toast(err.message, 'err'); } });
    q('#w-renameall')?.addEventListener('click', async (e) => {
      busy(e.currentTarget);
      try {
        const r = await api('/admin/discord/rename-all', { method: 'POST', body: {} });
        toast(`${r.renamed} renamed, ${r.unchanged} already right${r.not_in_server ? `, ${r.not_in_server} not in the server` : ''}${r.failed.length ? `, ${r.failed.length} couldn't be` : ''}`, r.failed.length ? 'err' : 'ok');
        if (r.failed.length) {
          modal({ title: "Couldn't rename everyone", body: html`<div class="stack" style="gap:6px">${r.failed.map((f) => html`<div class="small"><b>${f.name}</b>: ${f.reason}</div>`)}</div>` });
        }
      } catch (err) { toast(err.message, 'err'); }
      busy(e.currentTarget, false);
    });
    q('#w-test')?.addEventListener('click', async (e) => {
      busy(e.currentTarget);
      try {
        await saveWelcome();
        const r = await api('/admin/discord/welcome-test', { method: 'POST', body: {} });
        toast(r.sent ? 'Sent: check your Discord DMs' : r.reason === 'dms closed' ? 'Your DMs are closed for this server' : 'Not sent', r.sent ? 'ok' : 'err');
      } catch (err) { toast(err.message, 'err'); }
      busy(e.currentTarget, false);
    });
    q('#recipechan')?.addEventListener('change', async (e) => {
      await api('/settings', { method: 'PUT', body: { recipe_channel_id: e.target.value } }).catch((err) => toast(err.message, 'err'));
      await loadMeta(); toast(e.target.value ? 'Recipe search channel saved. The bot posts its how-to there shortly' : 'Recipe search channel turned off');
    });
    q('#as-go')?.addEventListener('click', () => openChannelSetup({ onDone: reload }));
    q('#craftchan')?.addEventListener('change', async (e) => {
      await api('/settings', { method: 'PUT', body: { craft_channel_id: e.target.value } }).catch((err) => toast(err.message, 'err'));
      await loadMeta(); toast(e.target.value ? 'Crafting requests channel saved' : 'Crafting requests turned off');
    });
    q('#defchan')?.addEventListener('change', async (e) => {
      await api('/settings', { method: 'PUT', body: { discord_channel_id: e.target.value } }).catch((err) => toast(err.message, 'err'));
      await loadMeta(); toast('Default channel saved');
    });
  };
  const reload = async () => { if (!view.isConnected) return; d = await api('/admin/discord'); draw(); };
  draw();
  // Refresh while connecting so status and channels appear without reloading
  poll = setInterval(() => {
    if (!view.isConnected) return clearInterval(poll);
    if (document.activeElement && ['tok', 'sec'].includes(document.activeElement.id)) return;
    if (['starting', 'reconnecting'].includes(d.status?.state) || (d.status?.state === 'online' && !d.channels.length)) reload();
  }, 3000);
  return () => clearInterval(poll);
}

// ---------------- Discord: who can sign in ----------------
const SITE_ROLE_ROWS = [['admin', 'Admin', 'red'], ['raid_leader', 'Raid Leader', 'blue'], ['member', 'Member', ''], ['pug', 'Pug', 'purple']];

function accessCard(d) {
  const a = d.access;
  const ready = d.status?.state === 'online' && d.guilds.length;
  const roleChip = (siteRole, r) => html`<span class="chip role-chip ${a.role_map[siteRole].includes(r.id) ? 'on' : ''}" data-map="${siteRole}" data-rid="${r.id}" style="--rc:${r.color && r.color !== '#000000' ? r.color : '#9aa0b0'}"><span class="cls-dot" style="background:var(--rc)"></span>${r.name}</span>`;
  return html`<div class="card mt" id="access">
    <div class="card-h"><h3 class="grow">Who can sign in</h3>${a.role_sync ? html`<button class="btn sm" id="syncnow">${icon('refresh')}Sync roles now</button>` : ''}</div>
    <div class="card-b stack" style="gap:16px">
      ${!ready ? html`<div class="small muted">${icon('alert', 'role-ic')} Connect the bot and add it to your server first. Its roles show up here.</div>` : ''}
      <div class="form-grid">
        <label class="field">Your guild's Discord server
          <select id="ac-guild" ${d.guilds.length ? '' : 'disabled'}>${d.guilds.length ? d.guilds.map((g) => html`<option value="${g.id}" ${a.guild_id === g.id ? 'selected' : ''}>${g.name}</option>`) : html`<option>Bot isn't in a server yet</option>`}</select></label>
        <label class="field">How people join
          <select id="ac-mode">
            <option value="both" ${a.login_mode === 'both' ? 'selected' : ''}>Discord or username + password</option>
            <option value="discord" ${a.login_mode === 'discord' ? 'selected' : ''}>Discord only (no new password accounts)</option>
          </select></label>
      </div>
      <label class="check"><input type="checkbox" id="ac-req" ${a.require_member ? 'checked' : ''} /> Only members of this Discord server can sign in with Discord</label>
      <label class="check"><input type="checkbox" id="ac-sync" ${a.role_sync ? 'checked' : ''} /> Set site roles from Discord roles</label>
      <div id="ac-map" class="stack" style="gap:12px;${a.role_sync ? '' : 'display:none'}">
        <div class="small muted">Pick which Discord roles give each site role. If someone has several, the highest wins. The Site Owner account and roles an admin set by hand on the Members page are never changed.</div>
        ${SITE_ROLE_ROWS.map(([k, label, badge]) => html`<div class="map-row"><span class="badge ${badge}" style="min-width:96px;justify-content:center">${label}</span>
          <div class="chips">${d.roles.length ? d.roles.map((r) => roleChip(k, r)) : html`<span class="small dim">No roles reported yet</span>`}</div></div>`)}
        <label class="field" style="max-width:420px">Server members with none of these roles
          <select id="ac-norole">
            <option value="pending" ${a.no_role === 'pending' ? 'selected' : ''}>Wait for an admin to approve them</option>
            <option value="member" ${a.no_role === 'member' ? 'selected' : ''}>Become Members</option>
            <option value="deny" ${a.no_role === 'deny' ? 'selected' : ''}>Can't sign in</option>
          </select></label>
      </div>
      <div class="row"><button class="btn primary" id="ac-save">${icon('check')}Save sign-in rules</button>
        <span class="small dim">Roles update when people sign in and every 15 minutes. Anyone who leaves the server loses access.</span></div>
    </div></div>`;
}

function bindAccess(view, d, after) {
  const q = (sel) => view.querySelector(sel);
  if (!q('#access')) return;
  const map = JSON.parse(JSON.stringify(d.access.role_map));
  q('#ac-sync').onchange = (e) => { q('#ac-map').style.display = e.target.checked ? '' : 'none'; };
  view.querySelectorAll('[data-map]').forEach((c) => c.onclick = () => {
    const list = map[c.dataset.map];
    const i = list.indexOf(c.dataset.rid);
    if (i >= 0) list.splice(i, 1); else list.push(c.dataset.rid);
    c.classList.toggle('on', i < 0);
  });
  q('#ac-save').onclick = async (e) => {
    const body = {
      login_mode: q('#ac-mode').value, require_member: q('#ac-req').checked, role_sync: q('#ac-sync').checked,
      no_role: q('#ac-norole').value, role_map: map,
    };
    if (!q('#ac-guild').disabled) body.guild_id = q('#ac-guild').value;
    if (body.role_sync && !Object.values(map).some((l) => l.length) && body.no_role !== 'member') {
      if (!(await confirmDialog('No Discord roles picked', body.no_role === 'deny' ? 'Nobody except you would be able to sign in with Discord. Save anyway?' : 'Everyone signing in with Discord will wait for approval. Save anyway?', { danger: false, ok: 'Save' }))) return;
    }
    busy(e.currentTarget);
    try { await api('/admin/discord/access', { method: 'PUT', body }); toast('Sign-in rules saved'); await after(); }
    catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
  };
  q('#syncnow')?.addEventListener('click', async (e) => {
    busy(e.currentTarget);
    try { const r = await api('/admin/discord/sync', { method: 'POST', body: {} }); toast(`Checked ${r.synced} Discord member${r.synced === 1 ? '' : 's'}`); }
    catch (err) { toast(err.message, 'err'); }
    busy(e.currentTarget, false);
  });
}

// ---------------- Game data ----------------
const REFRESH_OPTS = [[0, 'Off'], [0.5, 'Every 30 minutes'], [1, 'Every hour'], [2, 'Every 2 hours'], [3, 'Every 3 hours'], [6, 'Every 6 hours'], [12, 'Every 12 hours'], [24, 'Once a day']];
async function dataSection(view, head) {
  let d = await api('/admin/gamedata');
  let poll;
  const when = (t) => (t ? new Date(t).toLocaleString() : 'never');
  const badgeFor = (st) => ({ ok: ['green', 'Up to date'], running: ['amber', 'Updating…'], error: ['red', 'Problem'], idle: ['', 'Waiting'] }[st] || ['', st || 'Waiting']);
  const draw = () => {
    const [gb, gl] = badgeFor(d.game?.state); const [bb, bl] = badgeFor(d.bis?.state);
    const okT = d.sources.filter((x) => x.wowtbc.item_count).length; const okW = d.sources.filter((x) => x.wowhead.item_count).length;
    const cell = (r, src) => { const x = r[src]; return html`<td>
      <div class="row" style="gap:6px;align-items:center">${x.item_count ? html`<span class="badge green">${x.item_count}</span>` : html`<span class="badge">0</span>`}
        <span class="small dim nowrap">${x.fetched_at ? relTime(x.fetched_at) : ''}</span>
        <button class="btn sm icon ghost" data-one="${r.spec_id}" data-src="${src}" title="Refresh">${icon('refresh')}</button></div>
      ${x.error ? html`<div class="small" style="color:var(--red);max-width:260px">${x.error}</div>` : ''}
      <input class="url-input" style="margin-top:4px" data-url="${r.spec_id}" data-src="${src}" value="${x.url_locked ? x.url : ''}" placeholder="${x.auto || 'automatic'}" /></td>`; };
    render(view, html`${head}
      <div class="grid g-2" style="margin-bottom:18px">
        <div class="card"><div class="card-h"><h3 class="grow">Items, bosses & loot</h3><span class="badge ${gb}"><span class="dot"></span>${gl}</span></div>
          <div class="card-b stack" style="gap:8px">
            <div class="small muted">From the <a href="https://github.com/wowsims/forever" target="_blank" rel="noopener">WoWSims Forever</a> database on GitHub, on the schedule below. New bosses are added automatically; bosses you delete stay deleted.</div>
            <div class="small">${d.game?.items ? `${d.game.items.toLocaleString()} items, ${d.game.drops?.toLocaleString() || 0} drops. ` : ''}Last changed: <b>${when(d.game?.updated_at)}</b> · last checked ${when(d.game?.checked_at)}</div>
            ${d.game?.note ? html`<div class="small gold-text">${d.game.note}</div>` : ''}
            ${d.game?.error ? html`<div class="small" style="color:var(--red)">${d.game.error}</div>` : ''}
            <label class="row" style="gap:8px;align-items:center"><span class="small nowrap">Refresh</span>
              <select data-sched="game_hours">${REFRESH_OPTS.map(([h, l]) => html`<option value="${h}" ${Number(d.schedule?.game_hours) === h ? 'selected' : ''}>${l}</option>`)}</select></label>
            <div class="small dim">Covers WoWSims items and drops, plus new loot from wowtbc.gg and foreverjournal.pro.</div>
            <div><button class="btn sm" data-refresh="game">${icon('refresh')}Check now</button></div>
          </div></div>
        <div class="card"><div class="card-h"><h3 class="grow">Best-in-slot lists</h3><span class="badge ${bb}"><span class="dot"></span>${bl}</span></div>
          <div class="card-b stack" style="gap:8px">
            <div class="small muted">Both lists are read on the schedule below, one spec at a time, and kept side by side. Items are matched by their game item ID, so both lists line up with the same loot. Players pick which list to rank by on each boss page; this sets what they see first.</div>
            <div class="small"><b>wowtbc.gg</b>: every slot's options in order (1 = BiS, 2 = next best…), DPS and tank lists sim-ranked, newest raid tier. <b>Wowhead</b>: guide tiers as numbers (1 BiS · 2 alternative · 3 Great · 4 Good · 5 Option).</div>
            <label class="row" style="gap:8px;align-items:center"><span class="small nowrap">Default list</span>
              <select id="bis-default">${[['wowtbc', 'wowtbc.gg'], ['wowhead', 'Wowhead']].map(([k, l]) => html`<option value="${k}" ${d.default_source === k ? 'selected' : ''}>${l}</option>`)}</select></label>
            <div class="small">wowtbc.gg: ${okT} of ${d.sources.length} specs · Wowhead: ${okW} of ${d.sources.length}. Last run: ${when(d.bis?.checked_at)}</div>
            ${d.bis?.error ? html`<div class="small" style="color:var(--red)">${d.bis.error}</div>` : ''}
            <label class="row" style="gap:8px;align-items:center"><span class="small nowrap">Refresh</span>
              <select data-sched="bis_hours">${REFRESH_OPTS.filter(([h]) => h === 0 || h >= 1).map(([h, l]) => html`<option value="${h}" ${Number(d.schedule?.bis_hours) === h ? 'selected' : ''}>${l}</option>`)}</select></label>
            <div><button class="btn sm" data-refresh="bis">${icon('refresh')}Refresh all BiS lists</button></div>
          </div></div>
      </div>
      ${(() => {
        // characters' gear re-checks (best gear and gear scores)
        const g = d.gear_recheck || {};
        const opts = [[0, 'Off'], [0.5, 'Every 30 minutes'], [1, 'Every hour'], [2, 'Every 2 hours'], [3, 'Every 3 hours'], [6, 'Every 6 hours'], [12, 'Every 12 hours'], [24, 'Once a day']];
        return html`<div class="card" style="margin-bottom:18px"><div class="card-h"><h3 class="grow">Character gear checks</h3>
          ${g.running ? html`<span class="badge amber"><span class="dot"></span>Checking ${g.checked + g.failed}/${g.total}</span>` : ''}</div>
          <div class="card-b stack" style="gap:8px">
            <div class="small muted">Every character is re-checked on the armory (profile and gear), one at a time, so the best gear seen on them, gear scores and upgrade sims stay current. Characters refreshed recently are skipped.</div>
            <label class="row" style="gap:8px;align-items:center"><span class="small nowrap">How often</span>
              <select id="gear-every">${opts.map(([h, l]) => html`<option value="${h}" ${Number(g.hours) === h ? 'selected' : ''}>${l}</option>`)}</select></label>
            <div class="small">${g.finished_at ? html`Last run ${relTime(g.finished_at)}: ${g.checked} checked${g.failed ? `, ${g.failed} couldn't be` : ''}.` : 'Not run since the server started.'}${g.next_at && !g.running ? html` Next run ${relTime(g.next_at)}.` : ''}</div>
            <div><button class="btn sm" data-refresh="gear" ${g.running ? 'disabled' : ''}>${icon('refresh')}Check everyone now</button></div>
            <label class="row" style="gap:8px;align-items:center;margin-top:6px"><span class="small nowrap">Gear score: points lost per 1% behind the best item</span>
              <select data-sched="gear_score_penalty">${[10, 15, 20, 25, 30, 40, 50].map((p) => html`<option value="${p}" ${Number(d.schedule?.gear_score_penalty) === p ? 'selected' : ''}>${p} (−1% = ${100 - p}, 0 at −${Math.round(1000 / p) / 10}%)</option>`)}</select></label>
          </div></div>`;
      })()}
      <div class="card"><div class="card-h"><h3 class="grow">BiS lists per spec</h3><span class="small dim">Paste an address to pin it if a page moves; clear it to go back to automatic</span></div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Spec</th><th>wowtbc.gg</th><th>Wowhead</th></tr></thead>
          <tbody>${d.sources.map((r) => html`<tr>
            <td class="nowrap"><span class="cls" style="color:${r.color}">${r.spec_name} ${r.class_name}</span></td>
            ${cell(r, 'wowtbc')}${cell(r, 'wowhead')}
          </tr>`)}</tbody></table></div></div>`);
    view.querySelectorAll('[data-sched]').forEach((sel) => sel.onchange = async () => {
      try { d.schedule = await api('/admin/gamedata/schedule', { method: 'PUT', body: { [sel.dataset.sched]: Number(sel.value) } }); toast('Saved'); }
      catch (err) { toast(err.message, 'err'); }
    });
    view.querySelector('#gear-every').onchange = async (e) => {
      try { d.gear_recheck = await api('/admin/gamedata/gear-recheck', { method: 'PUT', body: { hours: Number(e.target.value) } }); toast(Number(e.target.value) ? 'Saved' : 'Gear checks turned off'); draw(); }
      catch (err) { toast(err.message, 'err'); }
    };
    view.querySelector('#bis-default').onchange = async (e) => {
      await api('/admin/gamedata/default-source', { method: 'PUT', body: { source: e.target.value } }); toast('Default BiS list saved');
    };
    view.querySelectorAll('[data-refresh]').forEach((b) => b.onclick = async () => {
      await api('/admin/gamedata/refresh', { method: 'POST', body: { what: b.dataset.refresh } });
      toast(b.dataset.refresh === 'bis' ? 'Refreshing BiS lists (takes a few minutes)' : b.dataset.refresh === 'gear' ? 'Checking everyone on the armory (a few seconds each)' : 'Checking WoWSims data'); setTimeout(reload, 1500);
    });
    view.querySelectorAll('[data-one]').forEach((b) => b.onclick = async () => {
      await api('/admin/gamedata/refresh', { method: 'POST', body: { what: 'bis', spec_id: Number(b.dataset.one), source: b.dataset.src } });
      toast('Refreshing this list'); setTimeout(reload, 1500);
    });
    view.querySelectorAll('[data-url]').forEach((inp) => inp.onchange = async () => {
      try { await api('/admin/gamedata/bis-url', { method: 'PUT', body: { spec_id: Number(inp.dataset.url), source: inp.dataset.src, url: inp.value } }); toast(inp.value ? 'Address pinned; refresh to use it' : 'Back to automatic'); }
      catch (e) { toast(e.message, 'err'); }
    });
  };
  const reload = async () => { if (!view.isConnected) return; d = await api('/admin/gamedata'); draw(); };
  draw();
  poll = setInterval(() => { if (view.isConnected && (d.game?.state === 'running' || d.bis?.state === 'running') && !document.activeElement?.matches?.('input')) reload(); }, 4000);
  return () => clearInterval(poll);
}

// Shrinks an uploaded logo in the browser: a logo up to 256px (WebP, or PNG where WebP can't be made)
// and a 64px square tab icon (PNG). Small SVGs are kept as they are, since they stay sharp at any size.
const LOGO_PX = 256; const ICON_PX = 64;
async function shrinkLogo(file) {
  const asDataUrl = (blob) => new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => bad(new Error('Could not read that file')); r.readAsDataURL(blob); });
  const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
  const img = await new Promise((ok, bad) => {
    const url = URL.createObjectURL(file); const im = new Image();
    im.onload = () => ok(im); im.onerror = () => bad(new Error('That file is not an image the browser can open'));
    im.src = url;
  });
  const w = img.naturalWidth || LOGO_PX; const h = img.naturalHeight || LOGO_PX;
  const draw = (box, square) => {
    const scale = Math.min(1, box / Math.max(w, h)) || 1;
    const dw = isSvg ? box * (w / Math.max(w, h)) : Math.max(1, Math.round(w * scale));
    const dh = isSvg ? box * (h / Math.max(w, h)) : Math.max(1, Math.round(h * scale));
    const c = document.createElement('canvas');
    c.width = square ? box : Math.round(dw); c.height = square ? box : Math.round(dh);
    const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (c.width - dw) / 2, (c.height - dh) / 2, dw, dh);
    return c;
  };
  const toUrl = (canvas, type, q) => new Promise((ok) => canvas.toBlob((b) => ok(b), type, q)).then((b) => (b ? asDataUrl(b) : null));
  let logo;
  if (isSvg && file.size < 200 * 1024) logo = await asDataUrl(file);
  else {
    const c = draw(LOGO_PX, false);
    logo = await toUrl(c, 'image/webp', 0.9);
    if (!logo || !logo.startsWith('data:image/webp')) logo = await toUrl(c, 'image/png');
  }
  const icon = await toUrl(draw(ICON_PX, true), 'image/png');
  URL.revokeObjectURL(img.src);
  return { logo, icon };
}

// Guild roster: name one character in the guild; its armory roster becomes a pick list when adding characters
async function guildRosterCard(card) {
  if (!card) return;
  let g;
  try { g = await api('/guild-roster'); } catch { return; }
  const badge = g.state === 'ok' ? ['green', `${g.count} characters`] : g.state === 'running' ? ['amber', 'Reading…'] : g.state === 'error' ? ['red', 'Problem'] : ['', 'Not set up'];
  card.innerHTML = html`<div class="card-h"><h3 class="grow">Guild roster from the armory</h3><span class="badge ${badge[0]}"><span class="dot"></span>${badge[1]}</span></div>
    <div class="card-b stack" style="gap:10px">
      <div class="small muted">Members can pick their characters from the guild's armory roster when they add one, instead of typing names. Refreshed every 6 hours.</div>
      ${!g.armory_enabled ? html`<div class="small" style="color:var(--amber, #f0ad4e)">Needs the Blizzard API keys (BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET) set on the server.</div>` : ''}
      ${g.configured ? html`<div class="small">Guild: <b>${g.guild || 'unknown'}</b> (${(g.region || '').toUpperCase()}) · last read ${g.checked_at ? new Date(g.checked_at).toLocaleString() : 'never'}</div>` : ''}
      ${g.error ? html`<div class="small" style="color:var(--red)">${g.error}</div>` : ''}
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <input id="gchar" placeholder="Any character in the guild, e.g. Bank Meoff" style="flex:1;min-width:200px" />
        <button class="btn sm primary" id="gset">${g.configured ? 'Change guild' : 'Find guild'}</button>
        ${g.configured ? html`<button class="btn sm" id="gref">${icon('refresh')}Refresh</button><button class="btn sm ghost" id="gclear">Turn off</button>` : ''}
      </div>
    </div>`.s;
  const q = (s) => card.querySelector(s);
  q('#gset').onclick = async (e) => {
    const v = q('#gchar').value.trim(); if (!v) return toast('Type a character who is in the guild', 'err');
    busy(e.currentTarget);
    try { const r = await api('/admin/guild', { method: 'PUT', body: { character: v } }); toast(r.state === 'ok' ? `Found <${r.guild}>: ${r.count} characters` : r.error || 'Guild saved'); }
    catch (err) { toast(err.message, 'err'); }
    guildRosterCard(card);
  };
  q('#gref')?.addEventListener('click', async (e) => { busy(e.currentTarget); try { await api('/admin/guild/refresh', { method: 'POST', body: {} }); } catch (err) { toast(err.message, 'err'); } guildRosterCard(card); });
  q('#gclear')?.addEventListener('click', async () => { await api('/admin/guild', { method: 'PUT', body: { clear: true } }); guildRosterCard(card); });
}

// AI agents (owner): which roles may connect AI agents, and every agent on the site
async function aiCard(card) {
  if (!card) return;
  let d;
  try { d = await api('/admin/agents'); } catch { return; }
  const ROLE_LABEL = { off: 'Nobody (off)', owner: 'Only me (owner)', admin: 'Admins and up', raid_leader: 'Raid leaders and up', member: 'All members' };
  card.innerHTML = html`<div class="card-h"><h3 class="grow">AI agents</h3><span class="badge ${d.min_role === 'off' ? '' : 'green'}"><span class="dot"></span>${d.min_role === 'off' ? 'Off' : 'On'}</span></div>
    <div class="card-b stack" style="gap:10px">
      <div class="small muted">Members can connect an AI assistant such as Claude to the site from their profile. An agent never gets more access than its member: <b>read only</b> agents just look; <b>read and act</b> agents can also do what their member could (sign up, and for raid leaders schedule raids, fill rosters and post to Discord). Everything agents do shows in the activity log, marked with the agent.</div>
      <label class="field">Who can add agents<select id="aimin">${Object.entries(ROLE_LABEL).map(([k, l]) => html`<option value="${k}" ${d.min_role === k ? 'selected' : ''}>${l}</option>`)}</select></label>
      ${d.agents.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>Agent</th><th>Member</th><th>Access</th><th>Last used</th><th></th></tr></thead><tbody>
        ${d.agents.map((a) => html`<tr><td>${a.name}</td><td>${a.owner_name} <span class="dim small">${a.owner_role.replace('_', ' ')}</span></td><td>${a.level === 'act' ? 'Read and act' : 'Read only'}</td>
          <td class="small dim">${a.last_used ? relTime(a.last_used) : 'never'}</td><td><button class="btn sm ghost danger" data-stop="${a.id}">Stop</button></td></tr>`)}</tbody></table></div>`
        : html`<div class="small dim">No agents yet. Members add them under Profile → AI agents.</div>`}
    </div>`.s;
  card.querySelector('#aimin').onchange = async (e) => {
    try { await api('/admin/agents', { method: 'PUT', body: { min_role: e.target.value } }); toast('Saved'); aiCard(card); } catch (err) { toast(err.message, 'err'); }
  };
  card.querySelectorAll('[data-stop]').forEach((b) => b.onclick = async () => {
    if (!(await confirmDialog('Stop this agent?', 'Its link stops working straight away.', { ok: 'Stop agent' }))) return;
    await api(`/admin/agents/${b.dataset.stop}`, { method: 'DELETE' }); aiCard(card);
  });
}

// ---- Backups (owner) ----
const fmtSize = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
async function backupsSection(view, head) {
  if (state.me.role !== 'owner') { render(view, html`${head}<div class="card empty">${icon('lock')}<h3>Owner only</h3></div>`); return; }
  const d = await api('/admin/backups');
  const hours = Array.from({ length: 24 }, (_, h) => h);
  render(view, html`${head}
    <div class="grid g-2">
      <div class="card">
        <div class="card-h"><h3 class="grow">Automatic backups</h3></div>
        <div class="card-b stack" style="gap:12px">
          <label class="row" style="gap:8px"><input type="checkbox" id="b-on" ${d.enabled ? 'checked' : ''} /><b>Back up every day</b></label>
          <div class="form-grid">
            <label class="field">At<select id="b-hour">${hours.map((h) => html`<option value="${h}" ${h === d.hour ? 'selected' : ''}>${String(h).padStart(2, '0')}:00</option>`)}</select><span class="hint">Server time (TZ in the Docker stack)</span></label>
            <label class="field">Keep for<select id="b-keep">${[3, 7, 14, 30, 60, 90].map((n) => html`<option value="${n}" ${n === d.keep ? 'selected' : ''}>${n} days</option>`)}</select><span class="hint">The newest 3 are always kept</span></label>
          </div>
          <div class="small muted">Saved to <code>${d.dir}</code> in the container.${d.dir_set ? ' That folder is set by BACKUP_PATH in your Docker stack.' : html` <b>Set BACKUP_PATH in your Docker stack</b> to keep backups in a folder of your choice, outside the site's data. Until then they're kept with the data.`}</div>
          ${d.writable ? '' : html`<div class="badge red" style="white-space:normal">The site can't write to the backup folder. On the host, run <code>sudo chown 1000:1000 &lt;your BACKUP_PATH folder&gt;</code>, then press Back up now.</div>`}
          ${d.last ? html`<div class="small">Last daily backup ${relTime(d.last)}.</div>` : ''}
          ${d.last_error ? html`<div class="badge red" style="white-space:normal">Last backup failed: ${d.last_error}</div>` : ''}
          <div class="row" style="gap:8px"><button class="btn primary" id="b-save">Save</button><button class="btn" id="b-now">${icon('download')}Back up now</button></div>
        </div>
      </div>
      <div class="card">
        <div class="card-h"><h3 class="grow">Restore</h3></div>
        <div class="card-b stack" style="gap:10px">
          <div class="small muted">Restoring replaces everything on the site (raids, characters, DKP, settings, uploaded images) with the backup. The current data is backed up first. The site restarts and is back in a few seconds.</div>
          <label class="btn">${icon('upload')}Restore from a file…<input type="file" id="b-file" accept=".gz,application/gzip" hidden /></label>
        </div>
      </div>
    </div>
    <div class="card" style="margin-top:18px">
      <div class="card-h"><h3 class="grow">Backups</h3><span class="small dim">${d.backups.length}</span></div>
      <div class="card-b stack" style="gap:8px">
        ${d.backups.length ? d.backups.map((b) => html`<div class="row" style="gap:10px">
            <span class="grow"><b>${b.name}</b><br /><span class="small dim">${new Date(b.created_at).toLocaleString()} · ${fmtSize(b.size)}</span></span>
            <a class="btn sm" href="/api/admin/backups/${encodeURIComponent(b.name)}" download>${icon('download')}Download</a>
            <button class="btn sm" data-restore="${b.name}">Restore</button>
            <button class="btn sm ghost" data-del="${b.name}" title="Delete">${icon('trash')}</button>
          </div>`) : html`<div class="small dim">No backups yet.</div>`}
      </div>
    </div>`);
  const q = (s) => view.querySelector(s);
  const again = () => backupsSection(view, head);
  q('#b-save').onclick = async (e) => {
    busy(e.currentTarget);
    try { await api('/settings', { method: 'PUT', body: { backup_enabled: q('#b-on').checked ? '1' : '0', backup_hour: q('#b-hour').value, backup_keep: q('#b-keep').value } }); toast('Saved'); again(); }
    catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
  };
  q('#b-now').onclick = async (e) => {
    busy(e.currentTarget);
    try { const r = await api('/admin/backups', { method: 'POST', body: {} }); toast(`Saved ${r.name}`); again(); }
    catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
  };
  const waitForRestart = async () => {
    toast('Restoring. The site is restarting…');
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      try { const r = await fetch('/api/meta'); if (r.ok) { location.reload(); return; } } catch { /* still restarting */ }
    }
    toast("The site hasn't come back. Check the container in Portainer.", 'err');
  };
  view.querySelectorAll('[data-restore]').forEach((b) => b.onclick = async () => {
    if (!(await confirmDialog('Restore this backup?', `Everything on the site will be replaced with ${b.dataset.restore}. The current data is backed up first.`, { ok: 'Restore' }))) return;
    try { await api(`/admin/backups/${encodeURIComponent(b.dataset.restore)}/restore`, { method: 'POST', body: {} }); waitForRestart(); }
    catch (err) { toast(err.message, 'err'); }
  });
  view.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
    if (!(await confirmDialog('Delete this backup?', b.dataset.del, { ok: 'Delete' }))) return;
    try { await api(`/admin/backups/${encodeURIComponent(b.dataset.del)}`, { method: 'DELETE' }); again(); } catch (err) { toast(err.message, 'err'); }
  });
  q('#b-file').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (!(await confirmDialog('Restore from this file?', `Everything on the site will be replaced with ${f.name}. The current data is backed up first.`, { ok: 'Restore' }))) { e.target.value = ''; return; }
    const r = await fetch('/api/admin/backups-upload', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { toast(j.error || 'Restore failed', 'err'); e.target.value = ''; return; }
    waitForRestart();
  };
}

// ---------- AI agent feedback: what agents couldn't do; answers go into every agent's guide ----------
async function feedbackSection(view, head, filter = 'open') {
  let d;
  try { d = await api(`/admin/agent-feedback${filter ? `?status=${filter}` : ''}`); } catch (e) { render(view, html`${head}<div class="card card-b">${e.message}</div>`); return; }
  const LABEL = { open: 'Open', answered: 'Answered', planned: 'Planned', done: 'Done', wont: "Won't do" };
  render(view, html`${head}
    <div class="card card-b stack" style="gap:6px">
      <div class="small muted">When an AI agent can't do what its member asked, or doesn't know the proper way, it reports it here (tool errors are logged too).
        Answer it and leave <b>Share with agents</b> ticked: the answer is added to the guide every agent reads, so the next one knows. Mark it <b>Planned</b> or <b>Done</b> as features come.</div>
      <div class="row wrap" style="gap:6px">${[['open', 'Open'], ['answered', 'Answered'], ['planned', 'Planned'], ['done', 'Done'], ['wont', "Won't do"], ['', 'All']].map(([k, l]) => html`<button class="btn sm ${filter === k ? 'on' : ''}" data-filter="${k}">${l}</button>`)}</div>
    </div>
    <div class="stack" style="gap:10px;margin-top:12px">
      ${d.items.length ? d.items.map((f) => html`<div class="card card-b stack" style="gap:8px" data-fb="${f.id}">
        <div class="row wrap" style="gap:8px"><span class="badge ${f.kind === 'error' ? 'red' : f.kind === 'question' ? 'blue' : 'amber'}">${f.kind_label}</span>
          ${f.tool ? html`<code class="small">${f.tool}</code>` : ''}<span class="small dim">${f.member || 'someone'}${f.agent_name ? ` · ${f.agent_name}` : ''} · ${relTime(f.last_at)}${f.count > 1 ? ` · ${f.count} times` : ''}</span>
          <span class="badge right">${LABEL[f.status] || f.status}</span></div>
        ${f.request ? html`<div><span class="small muted">Asked:</span> ${f.request}</div>` : ''}
        <div><span class="small muted">Problem:</span> ${f.problem}</div>
        ${f.tried ? html`<div class="small dim">Tried: ${f.tried}</div>` : ''}
        <textarea rows="2" data-answer placeholder="Answer for agents: the proper way to do it, or what to tell the member">${f.answer || ''}</textarea>
        <div class="row wrap" style="gap:8px"><label class="check small" style="margin:0"><input type="checkbox" data-share ${f.share ? 'checked' : ''} /> Share with agents</label>
          <select data-status>${d.statuses.map((s) => html`<option value="${s}" ${s === f.status ? 'selected' : ''}>${LABEL[s] || s}</option>`)}</select>
          <span style="flex:1"></span><button class="btn sm ghost danger" data-del>${icon('trash')}</button><button class="btn sm primary" data-save>Save</button></div>
      </div>`) : html`<div class="card card-b muted">Nothing ${filter ? (LABEL[filter] || '').toLowerCase() : ''} here.</div>`}
    </div>`);
  view.querySelectorAll('[data-filter]').forEach((b) => b.onclick = () => feedbackSection(view, head, b.dataset.filter));
  view.querySelectorAll('[data-fb]').forEach((card) => {
    const id = card.dataset.fb;
    card.querySelector('[data-save]').onclick = async (e) => {
      busy(e.currentTarget);
      try {
        await api(`/admin/agent-feedback/${id}`, { method: 'PATCH', body: { answer: card.querySelector('[data-answer]').value, share: card.querySelector('[data-share]').checked, status: card.querySelector('[data-status]').value } });
        toast('Saved'); await loadMeta(); rerenderShell?.(); feedbackSection(view, head, filter);
      } catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    };
    card.querySelector('[data-del]').onclick = async () => {
      if (!(await confirmDialog('Delete this report?', 'It disappears from the list, and its answer from the agents\' guide.', { ok: 'Delete' }))) return;
      try { await api(`/admin/agent-feedback/${id}`, { method: 'DELETE' }); await loadMeta(); feedbackSection(view, head, filter); } catch (err) { toast(err.message, 'err'); }
    };
  });
}
