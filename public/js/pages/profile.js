import { state, api, loadMeta } from '../store.js';
import { shrinkSquare, userAvatar, html, render, icon, toast, busy, formData, copyText, USER_ROLES, relTime, raw } from '../ui.js';
import { rerenderShell } from '../app.js';
import { startTour } from '../tour.js';

export async function profilePage(view) {
  const me = state.me;
  const qs = new URLSearchParams(location.search);
  if (qs.get('linked')) toast('Discord linked!');
  if (qs.get('error')) toast(qs.get('error'), 'err');
  if (qs.toString()) history.replaceState({}, '', '/profile');
  render(view, html`
    <div class="page-head"><div><h1>Your profile</h1><div class="sub">Signed in as ${me.username ? `@${me.username}` : `@${me.discord_name} (Discord)`} · <span class="badge ${USER_ROLES[me.role].badge}">${USER_ROLES[me.role].label}</span></div></div></div>
    <div class="grid g-2">
      <div class="card">
        <div class="card-h"><span class="discord">${icon('discord', 'role-ic')}</span><h3 class="grow">Discord</h3>
          ${me.discord_id ? html`<span class="badge green"><span class="dot"></span>Linked</span>` : html`<span class="badge">Not linked</span>`}</div>
        <div class="card-b stack">
          ${me.discord_id ? html`<div>Linked to <b class="discord">@${me.discord_name || me.discord_id}</b>. Your Discord signups and characters show up here.</div>
            <div><button class="btn sm danger" id="unlink">Unlink Discord</button></div>`
          : html`<div class="muted">Link Discord to sign up for raids straight from the bot's raid posts. Characters you added through the bot will be merged into this account.</div>
            <div id="codebox"></div>
            <div class="row wrap">${state.meta.discord_login ? html`<a class="btn discord-btn" style="height:36px" href="/api/auth/discord?link=1">${icon('discord')}Link with Discord</a>` : ''}
              <button class="btn ${state.meta.discord_login ? '' : 'primary'}" id="gen">${icon('link')}${state.meta.discord_login ? 'Or use a /link code' : 'Get a link code'}</button></div>`}
        </div>
      </div>
      <form class="card" id="pf">
        <div class="card-h"><h3 class="grow">Account</h3></div>
        <div class="card-b form-grid">
          <div class="field full">Picture
            <div class="row" style="gap:12px;margin-top:6px">${userAvatar(me, 'avatar avatar-lg')}
              <label class="btn sm">${icon('upload')}Upload picture<input type="file" id="avfile" accept="image/png,image/jpeg,image/webp,image/gif" hidden /></label>
              ${me.avatar_source === 'upload' ? html`<button type="button" class="btn sm ghost" id="avremove">${me.discord_id ? 'Use my Discord picture' : 'Remove'}</button>` : ''}
              <span class="hint">${me.avatar_source === 'discord' ? 'Using your Discord picture. Upload one to use something else here.' : "Any size; it's cropped to a square and shrunk."}</span></div></div>
          <label class="field full">Display name<input name="display_name" value="${me.display_name}" maxlength="48" /></label>
          ${me.username ? html`<label class="field">Current password<input name="current_password" type="password" autocomplete="current-password" /></label>
          <label class="field">New password<input name="new_password" type="password" autocomplete="new-password" minlength="8" /></label>` : html`<div class="full small muted">You sign in with Discord, so there is no password to manage.</div>`}
          <div class="full"><button class="btn primary">Save</button></div>
        </div>
      </form>
      <div class="card" id="myatt" style="margin-top:18px"></div>
      <div class="card" id="notify" style="margin-top:18px"></div>
      <div class="card" id="calendar" style="margin-top:18px"></div>
      <div class="card" id="agents" style="margin-top:18px"></div>
      <div class="card" style="margin-top:18px">
        <div class="card-h"><h3 class="grow">Site tour</h3></div>
        <div class="card-b row wrap" style="gap:12px"><div class="small muted" style="flex:1;min-width:200px">A quick walk through the site's tools, ending with adding a character.</div>
          <button class="btn" id="tour">${icon('map')}Replay the tour</button></div>
      </div>
    </div>`);
  view.querySelector('#tour').onclick = () => startTour('full');
  agentsCard(view.querySelector('#agents'));
  notifyCard(view.querySelector('#notify'));
  calendarCard(view.querySelector('#calendar'));
  attendanceCard(view.querySelector('#myatt'));
  const setAvatar = async (body) => {
    try { await api('/me/avatar', { method: 'PUT', body }); await loadMeta(); toast(body.remove ? (state.me.discord_id ? 'Back to your Discord picture' : 'Picture removed') : 'Picture updated'); rerenderShell(); }
    catch (err) { toast(err.message, 'err'); }
  };
  view.querySelector('#avfile').onchange = async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) return toast('That file is over 25 MB', 'err');
    try { await setAvatar({ data: await shrinkSquare(file, 128) }); } catch (err) { toast(err.message, 'err'); }
  };
  view.querySelector('#avremove')?.addEventListener('click', () => setAvatar({ remove: true }));

  view.querySelector('#gen')?.addEventListener('click', async (e) => {
    busy(e.currentTarget);
    try {
      const { code } = await api('/me/link-code', { method: 'POST', body: {} });
      view.querySelector('#codebox').innerHTML = html`<div class="code-box">${code}</div>
        <div class="row" style="margin-top:10px"><div class="small muted" style="flex:1">In Discord, type <b>/link code:${code}</b> in any channel the bot can see. The code expires in 15 minutes.</div>
        <button class="btn sm" id="cp">${icon('copy')}Copy command</button></div>`.s;
      view.querySelector('#cp').onclick = () => copyText(`/link code:${code}`);
      // Watch for the link to complete
      const t = setInterval(async () => {
        if (!view.isConnected) return clearInterval(t);
        await loadMeta();
        if (state.me.discord_id) { clearInterval(t); toast('Discord linked!'); rerenderShell(); }
      }, 4000);
      setTimeout(() => clearInterval(t), 15 * 60e3);
    } catch (err) { toast(err.message, 'err'); }
    busy(e.currentTarget, false);
  });
  view.querySelector('#unlink')?.addEventListener('click', async () => {
    await api('/me/discord', { method: 'DELETE' }); await loadMeta(); toast('Discord unlinked'); rerenderShell();
  });
  const f = view.querySelector('#pf');
  f.onsubmit = async (e) => {
    e.preventDefault();
    const b = f.querySelector('button'); busy(b);
    try {
      const d = formData(f);
      if (!d.new_password) { delete d.new_password; delete d.current_password; }
      await api('/me', { method: 'PATCH', body: d });
      await loadMeta(); toast('Profile saved'); rerenderShell();
    } catch (err) { toast(err.message, 'err'); busy(b, false); }
  };
}

// Your AI agents: connect an assistant such as Claude to the site with your access (or less)
// Your attendance over the last few weeks (only raids where attendance was taken count)
async function attendanceCard(card) {
  const d = await api('/attendance').catch(() => null);
  const m = d?.members.find((x) => x.user_id === state.me.id);
  if (!d || !d.tracked || !m) { card.remove(); return; }
  const bits = [['Raids', `${m.attended} of ${m.counted}`], ['Late', m.late], ['Left early', m.left_early], ['No-shows', m.no_shows], ['Benched', m.benched], ...(m.excused ? [['Excused', m.excused]] : [])];
  card.innerHTML = html`<div class="card-h"><h3 class="grow">Your attendance</h3><span class="small dim">last ${d.weeks} weeks</span></div>
    <div class="card-b"><div class="row" style="gap:18px;flex-wrap:wrap">
      <div><div style="font-size:28px;font-weight:700" class="${m.pct >= 80 ? 'green-t' : m.pct >= 50 ? 'amber-t' : 'red-t'}">${m.pct}%</div><div class="small dim">attendance</div></div>
      ${bits.map(([k, v]) => html`<div><div style="font-size:18px;font-weight:600">${v}</div><div class="small dim">${k}</div></div>`)}
    </div></div>`.s;
}

// Calendar: a private link calendar apps subscribe to (Google, Apple, Outlook)
async function calendarCard(card, fresh = null) {
  const d = fresh || await api('/me/calendar').catch(() => null);
  if (!d) { card.remove(); return; }
  const url = d.path ? `${location.origin}${d.path}` : null;
  card.innerHTML = html`<div class="card-h"><h3 class="grow">Calendar</h3>${d.enabled ? html`<span class="badge green">On</span>` : ''}</div>
    <div class="card-b stack" style="gap:10px">
      <div class="small muted">Raids in your own calendar app (Google, Apple, Outlook), in your time zone, updating by themselves. The link is private to you.</div>
      <label class="field">Show<select id="cal-scope"><option value="mine" ${d.scope === 'mine' ? 'selected' : ''}>Raids I'm signed up for</option><option value="all" ${d.scope === 'all' ? 'selected' : ''}>Every raid</option></select></label>
      ${url ? html`<div class="row" style="gap:6px"><input readonly value="${url}" id="cal-url" style="flex:1" /><button class="btn sm" id="cal-copy">Copy</button></div>
        <div class="row" style="gap:6px;flex-wrap:wrap"><a class="btn sm primary" href="${url.replace(/^https?:/, 'webcal:')}">Open in my calendar app</a>
          <a class="btn sm" target="_blank" rel="noopener" href="https://calendar.google.com/calendar/r?cid=${encodeURIComponent(url.replace(/^https?:/, 'webcal:'))}">Add to Google Calendar</a></div>
        <div class="small dim">Copy it now: for privacy the site doesn't show it again. You can always make a new one.</div>`
      : d.enabled ? html`<div class="small">Your link is on${d.used_at ? `, last checked by your calendar ${relTime(d.used_at.replace(' ', 'T') + 'Z')}` : ''}.</div>` : ''}
      <div class="row" style="gap:6px">${d.enabled ? html`<button class="btn sm" id="cal-new">Make a new link</button><button class="btn sm ghost" id="cal-off">Turn off</button>` : html`<button class="btn sm primary" id="cal-on">Get my calendar link</button>`}</div>
    </div>`.s;
  const q = (x) => card.querySelector(x);
  const make = async () => { try { calendarCard(card, await api('/me/calendar', { method: 'POST', body: { scope: q('#cal-scope').value } })); } catch (e) { toast(e.message, 'err'); } };
  q('#cal-on')?.addEventListener('click', make);
  q('#cal-new')?.addEventListener('click', make);
  q('#cal-off')?.addEventListener('click', async () => { await api('/me/calendar', { method: 'DELETE' }); toast('Calendar link turned off'); calendarCard(card); });
  q('#cal-copy')?.addEventListener('click', () => copyText(url));
  q('#cal-scope').onchange = async () => { if (d.enabled) { await api('/me/calendar', { method: 'PATCH', body: { scope: q('#cal-scope').value } }); toast('Saved'); } };
}

// Raid notifications: Discord DMs when the next raid of a series opens
async function notifyCard(card) {
  const d = await api('/me/raid-notify').catch(() => null);
  if (!d || !d.enabled) { card.remove(); return; }
  card.innerHTML = html`<div class="card-h"><h3 class="grow">Raid notifications</h3></div>
    <div class="card-b stack" style="gap:10px">
      <div class="small muted">A Discord DM when the next raid of a repeating series opens for signups.${d.discord ? '' : ' Link Discord above to get them.'}</div>
      ${d.list.length ? d.list.map((x) => html`<div class="row" style="gap:8px"><span class="grow">🔔 ${x.title}</span><button class="btn sm ghost" data-off="${x.series_id}">Stop</button></div>`)
        : html`<div class="small dim">None yet. You'll be asked the first time you sign up for a repeating raid.</div>`}
      <label class="row" style="gap:8px"><input type="checkbox" id="nask" ${d.prompt_off ? '' : 'checked'} /><span class="small">Ask me when I sign up for a repeating raid</span></label>
    </div>`.s;
  card.querySelectorAll('[data-off]').forEach((b) => b.onclick = async () => { await api(`/me/raid-notify/${b.dataset.off}`, { method: 'DELETE' }); toast('Stopped'); notifyCard(card); });
  card.querySelector('#nask').onchange = async (e) => { await api('/me/raid-notify', { method: 'POST', body: { prompt_off: !e.target.checked } }); toast('Saved'); };
}

// How to connect an agent's link in the common AI apps (menu names change now and then, so the steps say what to look for)
function connectGuides() {
  const step = (title, items, note) => html`<details class="acc"><summary class="small"><span class="acc-chev">${icon('chevron')}</span><b>${title}</b></summary>
    <ol class="small" style="margin:8px 0 0;padding-left:22px;display:grid;gap:4px">${items.map((x) => html`<li>${raw(x)}</li>`)}</ol>
    ${note ? html`<div class="small dim" style="margin-top:6px">${note}</div>` : ''}</details>`;
  return html`<div class="stack" style="gap:8px">
    ${step('Add it to Claude', [
      'Click <b>Add agent</b> above and copy the connector link.',
      'In Claude (web or desktop), open <b>Settings → Connectors</b> and choose <b>Add custom connector</b>.',
      'Give it a name (for example the guild name), paste the link as the URL and click <b>Add</b>. Leave the OAuth settings empty.',
      'In a chat, open the tools menu (the <b>+</b> or sliders button) and make sure the connector is switched on.',
      'Try it: ask <i>"What raids am I signed up for?"</i>',
    ], 'On a Team or Enterprise plan, an organisation owner may need to add the connector first. Once added on the web, it also works in the Claude mobile app.')}
    ${step('Add it to ChatGPT', [
      'Click <b>Add agent</b> above and copy the connector link.',
      'In ChatGPT on the web, open <b>Settings → Apps</b> (or <b>Apps & Connectors</b>) → <b>Advanced settings</b> and turn on <b>Developer mode</b>.',
      'Go back and choose <b>Create</b> (a new app or connector). Give it a name and paste the link as the <b>MCP server URL</b>.',
      'Set <b>Authentication</b> to <b>No authentication</b>, so OAuth is off. With OAuth on, ChatGPT says it "couldn\'t discover OAuth settings".',
      'Tick <b>I understand and want to continue</b>, then create it.',
      'In a chat, open the <b>+</b> menu and pick the app, then try <i>"What raids am I signed up for?"</i>',
    ], 'Developer mode is only offered on some ChatGPT plans, and on business plans an admin may have to allow it.')}
    <div class="small dim">The link is the key: anyone with it gets this agent's access. If it leaks, remove the agent and add a new one.</div>
  </div>`;
}

async function agentsCard(card, shown = null) {
  if (!card) return;
  let d;
  try { d = await api('/me/agents'); } catch { card.remove(); return; }
  if (!d.allowed && !d.agents.length) { card.remove(); return; }
  card.innerHTML = html`<div class="card-h"><h3 class="grow">AI agents</h3></div>
    <div class="card-b stack" style="gap:12px">
      <div class="small muted">Connect an AI assistant such as Claude to this site as you. It never gets more access than you have. <b>Read only</b>: it can look at raids, members, crafting and the armory. <b>Read and act</b>: it can also do what you can, like signing you up${state.me.role !== 'member' ? ', scheduling raids, filling rosters and posting to Discord' : ''}. Everything it does shows in the activity log, marked with the agent.</div>
      ${shown ? html`<div class="stack" style="gap:6px"><div class="small"><b>Connector link for “${shown.name}”</b> (shown only now; anyone with it gets this agent's access):</div>
          <div class="row" style="gap:8px"><input readonly value="${shown.url}" id="agurl" style="flex:1;font-family:var(--mono, monospace);font-size:12px" /><button class="btn sm" id="agcopy">${icon('copy')}Copy</button></div>
          <div class="small dim">Copy it now, then follow the steps below for your AI app.</div></div>` : ''}
      ${d.agents.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>Agent</th><th>Access</th><th>Last used</th><th></th></tr></thead><tbody>
        ${d.agents.map((a) => html`<tr><td>${a.name}</td>
          <td><select data-level="${a.id}"><option value="read" ${a.level === 'read' ? 'selected' : ''}>Read only</option><option value="act" ${a.level === 'act' ? 'selected' : ''}>Read and act</option></select></td>
          <td class="small dim">${a.last_used ? new Date(a.last_used).toLocaleString() : 'never'}</td>
          <td><button class="btn sm ghost danger" data-remove="${a.id}">Remove</button></td></tr>`)}</tbody></table></div>` : ''}
      ${d.allowed ? html`<div class="row" style="gap:8px;flex-wrap:wrap;align-items:flex-end">
          <label class="field" style="flex:1;min-width:160px;margin:0">Name<input id="agname" placeholder="e.g. Claude" maxlength="40" /></label>
          <label class="field" style="margin:0">Access<select id="aglevel"><option value="read">Read only</option><option value="act">Read and act</option></select></label>
          <button class="btn primary" id="agadd">${icon('plus')}Add agent</button></div>`
        : html`<div class="small dim">The site owner has turned AI agents off for your role, so these agents are paused.</div>`}
      ${d.allowed ? connectGuides() : ''}
    </div>`.s;
  const q = (s) => card.querySelector(s);
  q('#agadd')?.addEventListener('click', async (e) => {
    const name = q('#agname').value.trim() || 'Claude';
    busy(e.currentTarget);
    try { const r = await api('/me/agents', { method: 'POST', body: { name, level: q('#aglevel').value } }); agentsCard(card, { name, url: r.url }); }
    catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
  });
  card.querySelectorAll('[data-level]').forEach((sel) => sel.onchange = async () => {
    try { await api(`/me/agents/${sel.dataset.level}`, { method: 'PATCH', body: { level: sel.value } }); toast(sel.value === 'act' ? 'This agent can now make changes for you' : 'This agent is now read only'); }
    catch (err) { toast(err.message, 'err'); }
  });
  card.querySelectorAll('[data-remove]').forEach((b) => b.onclick = async () => {
    try { await api(`/me/agents/${b.dataset.remove}`, { method: 'DELETE' }); toast('Agent removed; its link no longer works'); agentsCard(card); }
    catch (err) { toast(err.message, 'err'); }
  });
  q('#agcopy')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText(shown.url); toast('Link copied'); } catch { q('#agurl').select(); } });
}
