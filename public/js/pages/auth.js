import { state, api, loadMeta } from '../store.js';
import { html, render, icon, formData, busy, toast } from '../ui.js';
import { liveCards } from './strategies.js';
import { navigate } from '../app.js';

export async function authPage(root, mode = 'login', invite = null) {
  const setup = state.meta?.needs_setup;
  let inv = null;
  if (invite && !setup) {
    inv = await api(`/invites/check/${encodeURIComponent(invite)}`).catch(() => ({ valid: false, reason: 'Could not check this invite link.' }));
    if (!inv.valid) {
      render(root, html`<div class="auth-form" style="min-height:100vh"><div class="card stack" style="gap:12px;text-align:center">
        <img src="${state.meta.settings.logo_url || '/img/logo.svg'}" alt="" style="width:64px;margin:0 auto" /><h2>Invite not usable</h2>
        <div class="muted">${inv.reason} Ask an officer of ${state.meta.settings.guild_name} for a new link.</div>
        <a class="btn" href="/login" data-link>Go to sign in</a></div></div>`);
      return;
    }
  }
  if (setup) mode = 'register';
  const isReg = mode === 'register';
  // Discord-first when Discord sign-in is on (and always once a Site Owner exists in "Discord only" mode)
  const discordFirst = !setup && state.meta.discord_login;
  const discordOnly = state.meta.login_mode === 'discord' && !setup;
  const pwAllowed = !(discordOnly && isReg);
  const pwOpen = false;
  const pwFields = html`<label class="field">Username<input name="username" autocomplete="username" required minlength="3" /></label>
          ${isReg ? html`<label class="field">Display name<input name="display_name" placeholder="How the guild knows you" /></label>` : ''}
          <label class="field">Password<input name="password" type="password" autocomplete="${isReg ? 'new-password' : 'current-password'}" required minlength="${isReg ? 8 : 1}" /></label>
          <button class="btn primary" style="height:42px">${isReg ? 'Create account' : 'Sign in'}</button>`;
  render(root, html`
    <div class="auth-wrap">
      <section class="auth-art">
        <div class="runes"></div>
        <img class="crest" src="${state.meta.settings.logo_url || '/img/logo.svg'}" alt="" />
        <div class="guildname">${state.meta.settings.guild_name}</div>
        <h1>Forge your<br /><em>raid night.</em></h1>
        <p>Rosters, signups and specs for raiding in World of Warcraft: Forever. Sign up from the site or straight from Discord.</p>
        <div id="authlive" class="auth-live"></div>
        <div class="feat">
          <span>${icon('calendar')}Raid calendar</span>
          <span>${icon('users')}Drag-and-drop rosters</span>
          <span>${icon('discord')}Discord signups</span>
          <span>${icon('link')}Armory lookups</span>
        </div>
      </section>
      <section class="auth-form">
        <form class="card stack" id="f" style="gap:14px">
          <div>
            ${inv ? html`<span class="badge gold" style="margin-bottom:10px">${icon('link', 'role-ic')}You're invited${inv.role === 'raid_leader' ? ' as a Raid Leader' : ''}</span>` : ''}
            <h2>${setup ? 'Create the site owner account' : inv ? `Join ${state.meta.settings.guild_name}` : isReg ? 'Join the guild' : 'Welcome back'}</h2>
            <div class="muted small">${setup ? 'This first account owns the site and can promote admins.' : discordFirst ? 'Sign in with the Discord account you use in the guild server.' : inv ? 'Create an account, or continue with Discord, to start signing up for raids.' : isReg ? 'Create an account to sign up for raids.' : 'Sign in to manage raids and signups.'}</div>
          </div>
          ${discordFirst ? html`<a class="btn discord-btn" href="/api/auth/discord${inv ? `?invite=${invite}` : ''}" style="height:46px;font-size:15px">${icon('discord')}Continue with Discord</a>
            ${pwAllowed ? html`<details class="pw-details" ${pwOpen ? 'open' : ''}><summary class="small muted">${isReg ? 'Or create an account with a password' : 'Sign in with a password instead'}</summary><div class="stack" style="gap:14px;margin-top:12px">${pwFields}</div></details>` : ''}`
          : html`${pwFields}${state.meta.discord_login ? html`<div class="or"><span>or</span></div>
            <a class="btn discord-btn" href="/api/auth/discord${inv ? `?invite=${invite}` : ''}">${icon('discord')}Continue with Discord</a>` : ''}`}
          ${setup || inv || discordOnly ? '' : html`<div class="small muted" style="text-align:center">${isReg
            ? html`Already have an account? <a href="/login" data-link>Sign in</a>`
            : state.meta.settings.registration === 'closed' ? 'Joining is by invite link only. Ask an officer.' : html`New here? <a href="/register" data-link>Create an account</a>`}</div>`}
        </form>
      </section>
    </div>`);
  api('/live').then((live) => {
    const box = root.querySelector('#authlive');
    if (box && live.length) box.innerHTML = html`<div class="row" style="margin-bottom:10px;gap:8px"><span class="live-pill"><span class="dot"></span>LIVE</span><b>Strategy boards open now</b><span class="small dim">watch without signing in</span></div>${liveCards(live.slice(0, 4))}`.s;
  }).catch(() => {});
  const err = new URLSearchParams(location.search).get('error');
  if (err) { toast(err, 'err'); history.replaceState({}, '', location.pathname); }
  const f = root.querySelector('#f');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = f.querySelector('button');
    busy(btn);
    try {
      await api(isReg ? '/auth/register' : '/auth/login', { method: 'POST', body: { ...formData(f), invite: inv ? invite : undefined } });
      await loadMeta();
      if (!state.me) throw new Error('Signed in, but your browser did not keep the login cookie. Open the site through its https:// address.');
      toast(isReg ? 'Account created. Welcome!' : `Welcome back, ${state.me.display_name}`);
      navigate('/', { replace: !inv });
    } catch (err) { toast(err.message, 'err'); busy(btn, false); }
  });
}
