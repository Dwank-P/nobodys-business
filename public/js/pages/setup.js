// First-run setup: every step to get the site fully working, with links, live status and the fields to paste keys into
import { api, loadMeta, state } from '../store.js';
import { html, render, icon, toast, busy, copyText } from '../ui.js';

export async function setupPage(view) {
  let timer = null;
  const draw = async () => {
    if (!view.isConnected) return clearInterval(timer);
    let s;
    try { s = await api('/admin/setup'); } catch (e) { render(view, html`<div class="empty">${e.message}</div>`); return; }
    const st = s.steps;
    const total = Object.keys(st).length; const done = Object.values(st).filter((x) => x.done).length;
    const ext = (href, label) => html`<a href="${href}" target="_blank" rel="noopener">${label} ${icon('external', 'role-ic')}</a>`;
    const box = (n, key, title, opt, body) => html`<div class="card setup-card ${st[key].done ? 'done' : ''}" id="step-${key}">
      <div class="card-h"><div class="setup-num">${st[key].done ? icon('check') : n}</div><h3 class="grow">${title}${opt ? html` <span class="small dim" style="font-weight:400">optional</span>` : ''}</h3>
        <span class="badge ${st[key].done ? 'green' : 'amber'}"><span class="dot"></span>${st[key].done ? 'Done' : 'To do'}</span></div>
      <div class="card-b stack" style="gap:10px">${body}</div></div>`;
    const keyNote = (src) => (src === 'env' ? html`<div class="hint">Set on the server (environment variable), so nothing to paste here.</div>` : '');
    render(view, html`
      <div class="page-head"><div><h1>Set up ${state.meta.settings.guild_name}</h1>
        <div class="sub">Everything the site needs, in order. Each step shows where to click and what to paste; ticks update by themselves.</div></div>
        <div class="actions"><span class="badge ${done === total ? 'green' : 'amber'}">${done} of ${total} done</span>
          <button class="btn sm ghost" id="hide">${s.dismissed ? 'Show at sign-in' : 'Hide this guide'}</button></div></div>
      <div class="setup-bar"><span style="width:${Math.round((done / total) * 100)}%"></span></div>
      <div class="stack" style="gap:16px;max-width:860px">

      ${box(1, 'site', 'Your site address', false, html`
        <div class="small muted">Discord sign-in and bot links use the public address members open the site with, e.g. <code>https://raid.example.com</code>.</div>
        ${st.site.env ? html`<div class="row"><code class="copy-code">${st.site.url}</code></div><div class="hint">Set by SITE_URL on the server.</div>`
          : html`<div class="row" style="gap:8px"><input id="siteurl" value="${st.site.url}" style="flex:1" /><button class="btn primary" id="savesite">${st.site.done ? 'Update' : 'Use this address'}</button></div>
            <div class="hint">Filled in from how you opened the site. If that's a local address (like 192.168…), type the public one.</div>`}`)}

      ${box(2, 'discord_app', 'Create the Discord bot', false, html`
        <ol class="setup-list">
          <li>Open the ${ext('https://discord.com/developers/applications', 'Discord Developer Portal')} and sign in.</li>
          <li>Click <b>New Application</b>, name it (e.g. "${state.meta.settings.guild_name}"), accept the terms and <b>Create</b>.</li>
          <li>Optional: on <b>General Information</b>, add an app icon.</li>
          <li>Open <b>Bot</b> in the left menu. Click <b>Reset Token</b>, confirm, then <b>Copy</b>. Discord shows it only once.</li>
          <li>Paste it here. The site reads the Client ID from it and starts the bot.</li>
        </ol>
        ${st.discord_app.token_source === 'env' ? keyNote('env') : html`<div class="row"><input type="password" id="tok" placeholder="${st.discord_app.token_set ? 'Saved. Paste a new token to replace it' : 'Bot token'}" autocomplete="off" style="flex:1" /><button class="btn primary" id="savetok">Save token</button></div>`}
        ${st.discord_app.client_id ? html`<div class="small dim">Client ID: ${st.discord_app.client_id}</div>` : ''}
        <div class="hint">Keep the token private: it's stored on your server only and never shown again.</div>`)}

      ${box(3, 'discord_login', 'Sign in with Discord', false, html`
        <ol class="setup-list">
          <li>In the same app, open <b>OAuth2</b>.</li>
          <li>Under <b>Redirects</b> click <b>Add Redirect</b>, paste this address and <b>Save Changes</b>:
            <div class="row" style="margin-top:6px"><code class="copy-code">${st.discord_app.redirect_url}</code><button class="btn sm" id="cpredir">${icon('copy')}Copy</button></div></li>
          <li>Under <b>Client Secret</b> click <b>Reset Secret</b>, then <b>Copy</b>, and paste it here.</li>
        </ol>
        ${st.discord_login.secret_source === 'env' ? keyNote('env') : html`<div class="row"><input type="password" id="sec" placeholder="${st.discord_login.secret_set ? 'Saved. Paste a new one to replace it' : 'Client secret'}" autocomplete="off" style="flex:1" /><button class="btn primary" id="savesec">Save secret</button></div>`}
        <div class="hint">Members then log in with Discord, and their Discord roles can set their site role (Discord settings page).</div>`)}

      ${box(4, 'bot_invited', 'Add the bot to your server', false, html`
        ${st.bot_invited.invite_url ? html`<div class="small muted">Pick your guild's server and press <b>Authorise</b>. The permissions it asks for let it post raids, open crafting threads, tidy #recipe-search and set up its own channels in the next step.</div>
          <div><a class="btn discord-btn" style="display:inline-flex" href="${st.bot_invited.invite_url}" target="_blank" rel="noopener">${icon('discord')}Add bot to server</a></div>
          ${st.bot_invited.guilds.length ? html`<div class="small">In: <b>${st.bot_invited.guilds.map((g) => g.name).join(', ')}</b> · bot ${st.bot_invited.state}</div>` : html`<div class="small dim">Bot is ${st.bot_invited.state || 'off'}. This ticks once it has joined.</div>`}
          <div class="hint">Added the bot before? Open the link again: Discord updates its permissions without removing it.</div>`
          : html`<div class="small dim">Save the bot token first.</div>`}`)}

      ${box(5, 'channels', 'Channels', false, html`
        <div class="small muted">One click: the bot makes a category with <b>#raid-signups</b>, <b>#crafting-requests</b> and <b>#recipe-search</b>, sets who can do what in each, and the site starts using them. You can also pick existing channels on the Discord page.</div>
        <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn primary" id="autosetup" ${st.bot_invited.done ? '' : 'disabled'}>${icon('bolt')}Set up channels for me</button>
          <a class="btn" href="/admin/discord" data-link>Pick channels myself</a></div>
        <div class="small dim">${['signups', 'crafting', 'recipes'].map((k) => `${{ signups: 'Raid signups', crafting: 'Crafting requests', recipes: 'Recipe search' }[k]}: ${st.channels[k] ? '✓' : 'not set'}`).join(' · ')}</div>`)}

      ${box(6, 'blizzard', 'Blizzard armory API', false, html`
        <div class="small muted">Needed for character lookups, gear and talents in sims, the guild roster and crafting.</div>
        <ol class="setup-list">
          <li>Open ${ext('https://develop.battle.net/access/clients', 'develop.battle.net → API Access')} and sign in with your Battle.net account (it may ask you to accept the API terms).</li>
          <li>Click <b>Create Client</b>. Name it anything (e.g. "${state.meta.settings.guild_name}"). The redirect URL can be left empty; tick that you won't use it for a service people pay for, then <b>Save</b>.</li>
          <li>Copy the <b>Client ID</b> and <b>Client Secret</b> into these boxes.</li>
        </ol>
        ${st.blizzard.source === 'env' ? keyNote('env') : html`<div class="row" style="gap:8px;flex-wrap:wrap"><input id="bzid" placeholder="${st.blizzard.done ? 'Saved. Paste new keys to replace them' : 'Client ID'}" autocomplete="off" style="flex:1;min-width:200px" />
          <input id="bzsec" type="password" placeholder="Client Secret" autocomplete="off" style="flex:1;min-width:200px" /><button class="btn primary" id="savebz">Check & save</button></div>`}`)}

      ${box(7, 'guild', 'Your guild on the armory', false, html`
        <div class="small muted">Type any character in the guild. The site finds the guild, reads its roster for character pickers, and pulls everyone's professions for Crafting.</div>
        ${st.guild.done ? html`<div class="small">Guild: <b>${st.guild.guild}</b></div>` : ''}
        <div class="row" style="gap:8px"><input id="gchar" placeholder="e.g. Bank Meoff" style="flex:1" ${st.blizzard.done ? '' : 'disabled'} /><button class="btn primary" id="gset" ${st.blizzard.done ? '' : 'disabled'}>Find guild</button></div>
        ${st.blizzard.done ? '' : html`<div class="hint">Do the Blizzard step first.</div>`}`)}

      ${s.complete ? html`<div class="card card-b" style="text-align:center"><b>All set.</b> <span class="muted">Schedule a raid from Raids, or invite members from Members.</span></div>` : ''}
      </div>`);
    const q = (sel) => view.querySelector(sel);
    q('#hide').onclick = async () => { await api('/admin/setup', { method: 'PUT', body: { dismissed: !s.dismissed } }); await loadMeta(); toast(s.dismissed ? 'The guide shows at sign-in until it\'s done' : 'Hidden. Find it again under Settings → Setup guide'); draw(); };
    q('#cpredir')?.addEventListener('click', () => copyText(st.discord_app.redirect_url));
    const save = (sel, fn, ok) => q(sel)?.addEventListener('click', async (e) => {
      const btn = e.currentTarget; busy(btn);
      try { await fn(); toast(ok); await loadMeta(); setTimeout(draw, 1500); } catch (err) { toast(err.message, 'err'); busy(btn, false); }
    });
    save('#savesite', () => api('/admin/setup', { method: 'PUT', body: { site_url: q('#siteurl').value } }), 'Site address saved');
    save('#savetok', () => { const v = q('#tok').value.trim(); if (!v) throw new Error('Paste the bot token first'); return api('/admin/discord', { method: 'PUT', body: { token: v } }); }, 'Token saved. The bot is starting');
    save('#savesec', () => { const v = q('#sec').value.trim(); if (!v) throw new Error('Paste the client secret first'); return api('/admin/discord', { method: 'PUT', body: { client_secret: v } }); }, 'Sign in with Discord is on');
    save('#savebz', () => api('/admin/blizzard', { method: 'PUT', body: { client_id: q('#bzid').value, client_secret: q('#bzsec').value } }), 'Blizzard keys work and are saved');
    save('#gset', async () => { const v = q('#gchar').value.trim(); if (!v) throw new Error('Type a character who is in the guild'); const r = await api('/admin/guild', { method: 'PUT', body: { character: v } }); if (r.state === 'error') throw new Error(r.error); }, 'Guild found. Reading its roster and professions now');
    save('#autosetup', () => api('/admin/discord/setup-server', { method: 'POST', body: { category: state.meta.settings.guild_name, channels: { signups: true, crafting: true, recipes: true } } }), 'Channels ready');
  };
  await draw();
  // keep ticks live while the bot starts or joins a server
  timer = setInterval(() => { if (!document.hidden && !view.querySelector('input:focus')) draw(); }, 8000);
  return () => clearInterval(timer);
}
