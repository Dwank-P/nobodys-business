import { state, api, loadMeta } from '../store.js';
import { shrinkSquare, userAvatar, html, render, icon, toast, busy, formData, copyText, USER_ROLES } from '../ui.js';
import { rerenderShell } from '../app.js';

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
              ${me.avatar_url ? html`<button type="button" class="btn sm ghost" id="avremove">Remove</button>` : ''}
              <span class="hint">Any size; it's cropped to a square and shrunk.</span></div></div>
          <label class="field full">Display name<input name="display_name" value="${me.display_name}" maxlength="48" /></label>
          ${me.username ? html`<label class="field">Current password<input name="current_password" type="password" autocomplete="current-password" /></label>
          <label class="field">New password<input name="new_password" type="password" autocomplete="new-password" minlength="8" /></label>` : html`<div class="full small muted">You sign in with Discord, so there is no password to manage.</div>`}
          <div class="full"><button class="btn primary">Save</button></div>
        </div>
      </form>
    </div>`);
  const setAvatar = async (body) => {
    try { await api('/me/avatar', { method: 'PUT', body }); await loadMeta(); toast(body.remove ? 'Picture removed' : 'Picture updated'); rerenderShell(); }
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
