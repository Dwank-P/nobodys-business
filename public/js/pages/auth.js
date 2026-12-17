import { state, api, loadMeta } from '../store.js';
import { html, render, icon, formData, busy, toast } from '../ui.js';
import { liveCards } from './strategies.js';
import { navigate } from '../app.js';

export function authPage(root, mode = 'login') {
  const setup = state.meta?.needs_setup;
  if (setup) mode = 'register';
  const isReg = mode === 'register';
  render(root, html`
    <div class="auth-wrap">
      <section class="auth-art">
        <div class="runes"></div>
        <img class="crest" src="/img/logo.svg" alt="" />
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
            <h2>${setup ? 'Create the Guild Master account' : isReg ? 'Join the guild' : 'Welcome back'}</h2>
            <div class="muted small">${setup ? 'This first account owns the site and can promote admins.' : isReg ? 'Create an account to sign up for raids.' : 'Sign in to manage raids and signups.'}</div>
          </div>
          <label class="field">Username<input name="username" autocomplete="username" required minlength="3" /></label>
          ${isReg ? html`<label class="field">Display name<input name="display_name" placeholder="How the guild knows you" /></label>` : ''}
          <label class="field">Password<input name="password" type="password" autocomplete="${isReg ? 'new-password' : 'current-password'}" required minlength="${isReg ? 8 : 1}" /></label>
          <button class="btn primary" style="height:42px">${isReg ? 'Create account' : 'Sign in'}</button>
          ${state.meta.discord_login ? html`<div class="or"><span>or</span></div>
            <a class="btn discord-btn" href="/api/auth/discord">${icon('discord')}Continue with Discord</a>` : ''}
          ${setup ? '' : html`<div class="small muted" style="text-align:center">${isReg
            ? html`Already have an account? <a href="/login" data-link>Sign in</a>`
            : state.meta.settings.registration === 'closed' ? 'Registration is invite-only. Ask an officer.' : html`New here? <a href="/register" data-link>Create an account</a>`}</div>`}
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
      await api(isReg ? '/auth/register' : '/auth/login', { method: 'POST', body: formData(f) });
      await loadMeta();
      if (!state.me) throw new Error('Signed in, but your browser did not keep the login cookie. Open the site through its https:// address.');
      toast(isReg ? 'Account created. Welcome!' : `Welcome back, ${state.me.display_name}`);
      navigate('/', { replace: true });
    } catch (err) { toast(err.message, 'err'); busy(btn, false); }
  });
}
