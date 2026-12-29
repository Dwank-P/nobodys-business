import { state, api, can, classById } from '../store.js';
import { html, render, icon, esc, roleIcon, ROLE_META, STATUS_META, instanceBanner, fmtDate, toast, modal, confirmDialog, busy, copyText, relTime, raw, itemLink } from '../ui.js';
import { bossPage } from './boss.js';
import { raidModal, characterModal, classColor, compBar, deleteRaidFlow, seriesModal, portrait, gearScoreSlot } from '../components.js';
import { navigate } from '../app.js';
import { activityRow } from './dashboard.js';
import { newBoardModal } from './strategies.js';

const ROLES = ['tank', 'healer', 'melee', 'ranged'];

// After a first signup for a repeating raid: offer a Discord DM when the next one opens
function offerNotifications(o) {
  const hasDiscord = !!state.me.discord_id;
  const { el, close } = modal({ title: 'Get told about the next one?', body: html`<div class="stack" style="gap:8px">
      <div>Want a Discord message when the next <b>${o.title}</b> opens for signups?</div>
      ${hasDiscord ? '' : html`<div class="small muted">Link Discord on your profile first, so the bot can message you.</div>`}</div>`,
    footer: html`<button class="btn ghost" data-a="never">Don't ask again</button><button class="btn" data-a="later">Not now</button><button class="btn primary" data-a="yes" ${hasDiscord ? '' : 'disabled'}>Yes, tell me</button>` });
  el.querySelectorAll('[data-a]').forEach((b) => b.onclick = async () => {
    try { await api('/me/raid-notify', { method: 'POST', body: { series_id: o.series_id, choice: b.dataset.a } }); } catch { /* ignore */ }
    if (b.dataset.a === 'yes') toast("You'll get a Discord DM when the next one opens");
    close();
  });
}

export async function raidPage(view, id) {
  let raid;
  let myChars = [];
  let tab = new URLSearchParams(location.search).get('tab') || 'roster';
  let dragging = null;
  let poll;

  async function load() {
    [raid, myChars] = await Promise.all([api(`/raids/${id}`), api('/characters')]);
  }

  function draw() {
    const r = raid;
    const mgr = r.can_manage;
    const mine = r.signups.find((s) => s.user_id === state.me.id);
    const start = new Date(r.starts_at);
    const end = new Date(start.getTime() + r.duration_min * 60e3);
    render(view, html`
      <div class="raid-hero ${instanceBanner(r.instance_short, r.instance_name || r.title)}">
        <div class="inner">
          <div style="min-width:0">
            <div class="row small" style="gap:8px;color:rgba(255,255,255,.75);letter-spacing:.12em;text-transform:uppercase;font-weight:600">
              <a href="/raids" data-link style="color:inherit">Raids</a> / ${r.instance_name || 'Custom raid'}
            </div>
            <h1 style="margin-top:6px">${r.title}</h1>
            <div class="meta">
              <span>${icon('calendar')}${start.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
              <span>${icon('clock')}${start.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} – ${end.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} (${relTime(r.starts_at)})</span>
              <span>${icon('users')}${r.size}-man</span>
              <span>${icon('crown')}Led by ${r.creator_name || 'unknown'}${r.managers.length ? ` + ${r.managers.map((m) => m.display_name).join(', ')}` : ''}</span>
              ${statusBadge(r)}
              ${r.discord_message_id ? html`<span class="badge blue">${icon('discord')}${r.target_channel_id && r.discord_posted_channel_id && r.target_channel_id !== r.discord_posted_channel_id ? `Moving to #${r.target_channel_name || 'new channel'}…` : `Posted in #${r.posted_channel_name || 'Discord'}`}</span>`
                : r.discord_post && r.post_before_hours != null && Date.now() < new Date(r.starts_at).getTime() - r.post_before_hours * 3600e3
                  ? html`<span class="badge" title="Change this in Edit, or post it now">${icon('clock')}Signups post to #${r.target_channel_name || '…'} ${new Date(new Date(r.starts_at).getTime() - r.post_before_hours * 3600e3).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>`
                : r.discord_post ? html`<span class="badge">${icon('discord')}Posting to #${r.target_channel_name || '…'}</span>`
                : mgr && state.meta.bot_enabled && r.target_channel_name ? html`<span class="badge">${icon('discord')}Will post to #${r.target_channel_name}</span>` : ''}
            </div>
          </div>
          ${can('member') ? html`<div class="actions" style="margin-left:auto">
            <a class="btn sm" href="/strategies?instance=${r.instance_id || ''}" data-link>${icon('map')}Strategies</a>
            <button class="btn sm" id="plan">${icon('pen')}Plan on map</button></div>` : ''}
          ${mgr ? html`<div class="actions" style="margin-left:0">
            <button class="btn sm" id="edit">${icon('edit')}Edit</button>
            ${r.status === 'open' ? html`<button class="btn sm" data-status="locked">${icon('lock')}Lock signups</button>` : r.status === 'locked' ? html`<button class="btn sm" data-status="open">${icon('unlock')}Reopen</button>` : ''}
            ${state.meta.bot_enabled && r.signups.some((s) => s.roster_state === 'roster') ? html`<button class="btn sm" id="finalteam" title="${r.roster_message_id ? 'Post the team again (pings the players)' : 'Post the roster to the raid channel and ping the players'}">${icon('check')}${r.roster_message_id ? 'Repost final team' : 'Post final team'}</button>` : ''}
            ${state.meta.bot_enabled ? html`<button class="btn sm" id="discord">${icon('discord')}${r.discord_message_id ? 'Repost' : r.discord_post && r.post_before_hours != null ? 'Post now' : 'Post'} to Discord</button>` : ''}
            ${can('raid_leader') ? html`<button class="btn sm" id="dup" title="Copy to next week">${icon('copy')}Next week</button>` : ''}
            <button class="btn sm danger icon" id="del" title="Delete raid">${icon('trash')}</button>
          </div>` : ''}
        </div>
      </div>

      ${r.series?.active ? html`<div class="card card-b row small" style="margin-bottom:18px;gap:10px">${icon('refresh')}<span class="grow">Repeats every ${r.series.every_days === 7 ? 'week' : `${r.series.every_days} days`}.</span>
        ${can('raid_leader') ? html`<button class="btn sm" id="editseries">Manage series</button>` : ''}</div>` : ''}
      ${r.description ? html`<div class="card card-b" style="margin-bottom:18px;white-space:pre-wrap">${r.description}</div>` : ''}

      <div class="grid" style="grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);margin-bottom:18px" id="top-grid">
        ${mySignupCard(r, mine)}
        <div class="card card-b">${compBar(r.summary.roles, r)}
          <div class="row small muted" style="margin-top:10px;gap:14px;flex-wrap:wrap">
            ${Object.entries(STATUS_META).map(([k, v]) => html`<span class="row" style="gap:6px"><span class="st st-${k}"></span>${r.summary.counts[k]} ${v.label.toLowerCase()}</span>`)}
          </div>
          <div class="progress" style="margin-top:12px" title="Rostered"><span style="width:${Math.min(100, (r.summary.counts.roster / r.size) * 100)}%"></span></div>
          <div class="small dim" style="margin-top:6px">${r.summary.counts.roster} of ${r.size * (r.team_count || 1)} rostered${(r.team_count || 1) > 1 ? ` in ${r.team_count} teams` : ''} · ${r.summary.counts.bench} on bench</div>
        </div>
      </div>
      ${lootCard(r, mine)}

      <div class="tabs">
        ${[['roster', 'Roster'], ['signups', `Signups (${r.signups.length})`], ['comp', 'Composition'], ...(r.instance_id ? [['night', 'Raid night'], ...(state.me.role === 'pug' ? [] : [['addon', 'Addon']])] : []), ...(mgr && new Date(r.starts_at) > Date.now() - 6 * 3600e3 ? [['ready', 'Readiness']] : []), ...(mgr && new Date(r.starts_at) - Date.now() < 2 * 3600e3 ? [['attendance', 'Attendance']] : []), ...(mgr ? [['managers', 'Managers']] : [])].map(([k, l]) =>
          html`<a href="?tab=${k}" class="${tab === k ? 'on' : ''}" data-tab="${k}">${l}</a>`)}
      </div>
      <div id="tab"></div>`);

    view.querySelectorAll('[data-tab]').forEach((a) => a.onclick = (e) => { e.preventDefault(); tab = a.dataset.tab; history.replaceState({}, '', `?tab=${tab}`); draw(); });
    bindHero();
    bindMySignup(mine);
    bindLoot(mine);
    const t = view.querySelector('#tab');
    if (tab === 'roster') drawRoster(t);
    else if (tab === 'signups') drawSignups(t);
    else if (tab === 'comp') drawComp(t);
    else if (tab === 'managers') drawManagers(t);
    else if (tab === 'night') drawNight(t);
    else if (tab === 'addon') drawAddon(t);
    else if (tab === 'attendance') drawAttendance(t);
    else if (tab === 'ready') drawReadiness(t);
    if (window.innerWidth < 1000) view.querySelector('#top-grid').style.gridTemplateColumns = '1fr';
  }

  // ---------------- Hero actions ----------------
  function bindHero() {
    const q = (s) => view.querySelector(s);
    q('#plan')?.addEventListener('click', () => newBoardModal({ instance_id: raid.instance_id }));
    q('#edit')?.addEventListener('click', () => raidModal({ raid, onSaved: async () => { await refresh(); } }));
    q('#editseries')?.addEventListener('click', () => seriesModal(raid.series.id, { onSaved: async () => { try { await refresh(); } catch { navigate('/raids'); } } }));
    view.querySelectorAll('[data-status]').forEach((b) => b.onclick = async () => {
      try { raid = { ...(await api(`/raids/${id}`, { method: 'PATCH', body: { status: b.dataset.status } })), can_manage: true }; await refresh(); toast(b.dataset.status === 'locked' ? 'Signups locked' : 'Signups reopened'); }
      catch (e) { toast(e.message, 'err'); }
    });
    q('#finalteam')?.addEventListener('click', async (e) => {
      busy(e.currentTarget);
      try { await api(`/raids/${id}/discord/roster`, { method: 'POST', body: {} }); toast('The bot will post the final team within a few seconds. It updates itself if you change the roster.'); await refresh(); }
      catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    });
    q('#discord')?.addEventListener('click', async (e) => {
      busy(e.currentTarget);
      try { await api(`/raids/${id}/discord`, { method: 'POST', body: { repost: !!raid.discord_message_id } }); toast('The bot will post this raid within a few seconds'); await refresh(); }
      catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    });
    q('#dup')?.addEventListener('click', async () => {
      try { const n = await api(`/raids/${id}/duplicate`, { method: 'POST', body: {} }); toast('Copied to next week'); navigate(`/raids/${n.id}`); }
      catch (e) { toast(e.message, 'err'); }
    });
    q('#del')?.addEventListener('click', async () => {
      try { if (await deleteRaidFlow(raid)) navigate('/raids'); }
      catch (e) { toast(e.message, 'err'); }
    });
  }

  // ---------------- Loot rules and soft reserves ----------------
  // a character's name, linking to their armory page (pugs and unknown realms just show the name)
  const armoryName = (s, cls = '') => (s.armory_url
    ? html`<a class="armory-link ${cls}" href="${s.armory_url}" target="_blank" rel="noopener" draggable="false" title="Open ${s.full_name} on the armory">${s.full_name}</a>`
    : html`<span class="${cls}">${s.full_name}</span>`);
  let lootItems = null;
  // soft reserve raids: green shirt when someone has picked all their reserves, yellow part way, red none
  const srState = (s) => {
    const L = raid.loot;
    if (L?.mode !== 'softres' || s.status === 'absent') return null;
    const n = L.sr_done?.[s.character_id] || 0;
    return n >= L.sr_count ? 'full' : n ? 'part' : 'none';
  };
  const srShirt = (s) => {
    const st = srState(s);
    if (!st) return '';
    const n = raid.loot.sr_done?.[s.character_id] || 0;
    return html`<span class="sr-shirt sr-${st}" title="Soft reserves: ${n} of ${raid.loot.sr_count}">${icon('shirt')}</span>`;
  };
  function lootCard(r, mine) {
    const L = r.loot;
    if (!L) return '';
    const byItem = new Map();
    // tier piece reserves are listed under the token they drop as, with the piece named
    for (const x of L.reserves) {
      const k = x.token_id || x.item_id;
      if (!byItem.has(k)) byItem.set(k, { id: k, name: x.token_id ? x.token_name : x.item_name || `Item ${k}`, quality: x.token_id ? 4 : x.quality, token: !!(x.token || x.token_id), who: [] });
      byItem.get(k).who.push(x.token_id ? { ...x, via: x.item_name } : x);
    }
    const mineRes = mine ? L.reserves.filter((x) => x.character_id === mine.character_id).map((x) => x.item_id) : [];
    return html`<div class="card" style="margin-bottom:18px" id="lootcard">
      <div class="card-h"><h3 class="grow">Loot: ${L.label}</h3>${L.mode === 'softres' ? html`<span class="small dim">${L.reserves.length} reserved${L.sr_locked ? '' : L.sr_open ? '' : ' · closed'}</span>
        ${L.sr_locked ? html`<span class="badge amber">${icon('lock', 'role-ic')}Locked</span>` : ''}
        ${r.can_manage ? html`<button class="btn sm" id="sr-lock" title="${L.sr_locked ? 'Let members change their own reserves again' : 'Stop members changing their reserves; raid managers still can'}">${icon(L.sr_locked ? 'unlock' : 'lock')}${L.sr_locked ? 'Unlock' : 'Lock'} reserves</button>` : ''}` : ''}</div>
      <div class="card-b stack" style="gap:10px">
        <ul class="small muted" style="margin:0;padding-left:18px">${L.rules.map((x) => html`<li>${x.replace(/`/g, '')}</li>`)}</ul>
        ${L.mode === 'softres' ? html`
          ${mine && mine.status !== 'absent' ? html`<div class="row" style="gap:8px;flex-wrap:wrap;align-items:flex-start">
              <div class="grow" style="min-width:220px"><b class="small">Your reserves (${mineRes.length}/${L.sr_count})</b>
                <div class="sr-mine">${mineRes.length ? mineRes.map((id) => { const x = L.reserves.find((r) => r.character_id === mine.character_id && r.item_id === id) || {}; return html`<span class="badge">${itemLink(id, x.item_name, x.quality)}${x.token_id ? html`<span class="dim"> · ${x.token_name}</span>` : ''}</span>`; }) : html`<span class="small dim">None yet.</span>`}</div></div>
              ${L.sr_open || r.can_manage ? html`<button class="btn sm primary" id="sr-pick">${icon('edit')}Choose reserves</button>` : L.sr_locked ? html`<span class="small dim">${icon('lock', 'role-ic')}Locked: ask a raid leader to change them.</span>` : ''}</div>`
            : html`<div class="small dim">Sign up to soft reserve.</div>`}
          ${(() => {
            const going = r.signups.filter((s) => s.status !== 'absent');
            const by = { full: [], part: [], none: [] };
            for (const s of going) by[srState(s)].push(s);
            if (!going.length) return '';
            return html`<div class="sr-who small">
              <span class="sr-shirt sr-full">${icon('shirt')}</span> ${by.full.length} done
              ${by.part.length ? html` · <span class="sr-shirt sr-part">${icon('shirt')}</span> ${by.part.length} part way` : ''}
              · <span class="sr-shirt sr-none">${icon('shirt')}</span> ${by.none.length} not yet
              ${by.part.length + by.none.length ? html`<div class="dim" style="margin-top:4px">Still to pick: ${[...by.none, ...by.part].map((s) => html`<span class="sr-name" style="color:${classColor(s)}">${s.full_name}</span>`).reduce((a, x, i) => (i ? [...a, ', ', x] : [x]), [])}</div>` : ''}
            </div>`;
          })()}
          ${r.can_manage ? (() => {
            // raid managers: each player's reserves, with a button to change them
            const going = r.signups.filter((s) => s.status !== 'absent').sort((a, b) => a.full_name.localeCompare(b.full_name));
            if (!going.length) return '';
            return html`<details class="sr-players"><summary class="small">Change a player's reserves</summary><div class="stack" style="gap:4px;margin-top:6px">${going.map((s) => {
              const theirs = L.reserves.filter((x) => x.character_id === s.character_id);
              return html`<div class="row small" style="gap:8px"><span style="color:${classColor(s)};min-width:140px"><b>${s.full_name}</b>${srShirt(s)}</span>
                <span class="grow dim">${theirs.length ? theirs.map((x) => itemLink(x.item_id, x.item_name, x.quality)).reduce((acc, x, i) => (i ? [...acc, ', ', x] : [x]), []) : 'none'}</span>
                <button class="btn sm ghost" data-sr-edit="${s.character_id}">${icon('edit')}Edit</button></div>`;
            })}</div></details>`;
          })() : ''}
          ${byItem.size ? html`<details><summary class="small">Everyone's reserves</summary><div class="sr-list">${[...byItem.values()].map((it) => html`<div class="small"><b>${itemLink(it.id, it.name, it.quality)}</b>${it.token ? html` <span class="badge">Tier token</span>` : ''} <span class="dim">· ${it.who.map((w) => (w.via ? `${w.full_name} (${w.via})` : w.full_name)).join(', ')}</span></div>`)}</div></details>` : ''}` : ''}
      </div></div>`;
  }
  function bindLoot(mine) {
    view.querySelector('#sr-pick')?.addEventListener('click', (e) => openPicker(mine, e.currentTarget));
    // raid managers: change anyone's reserves, and lock them so only managers can
    view.querySelectorAll('[data-sr-edit]').forEach((b) => b.onclick = () => openPicker(raid.signups.find((s) => s.character_id === Number(b.dataset.srEdit)), b));
    view.querySelector('#sr-lock')?.addEventListener('click', async (e) => {
      const lock = !raid.loot.sr_locked;
      busy(e.currentTarget);
      try { raid.loot = await api(`/raids/${raid.id}/softres/lock`, { method: 'POST', body: { locked: lock } }); toast(lock ? 'Soft reserves locked' : 'Soft reserves unlocked'); draw(); }
      catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    });
  }
  // mine: the signup whose reserves to change (a manager may pick someone else's)
  async function openPicker(mine, btn) {
    if (!mine) return;
    const forOther = mine.user_id !== state.me.id;
    {
      busy(btn);
      try { lootItems = lootItems || await api(`/raids/${raid.id}/loot-items`); } catch (e) { toast(e.message, 'err'); busy(btn, false); return; }
      busy(btn, false);
      const L = raid.loot;
      const chosen = new Set(L.reserves.filter((x) => x.character_id === mine.character_id).map((x) => x.item_id));
      // tier tokens and pieces only for their class, tokens first under each boss
      const cls = mine.class_id;
      const usable = (i) => chosen.has(i.id) || !cls || (i.token ? i.classes.includes(cls) : !i.token_id || i.piece_classes.includes(cls));
      const pickable = lootItems.filter(usable);
      const bosses = [...new Set(pickable.map((i) => i.boss))];
      const ofBoss = (b) => { const l = pickable.filter((i) => i.boss === b); return [...l.filter((i) => i.token), ...l.filter((i) => !i.token)]; };
      // start from what's on a BiS list for their class, when there's BiS data for it; a box shows everything
      const bisFor = (i) => chosen.has(i.id) || (cls && (i.bis_classes || []).includes(cls));
      const hasBis = !!cls && pickable.some((i) => (i.bis_classes || []).includes(cls));
      const cname = classById(cls)?.name || 'your class';
      const { el, close } = modal({
        title: forOther ? `${mine.full_name}'s soft reserves (up to ${L.sr_count})` : `Soft reserves (up to ${L.sr_count})`, wide: true,
        body: html`<div class="stack" style="gap:10px"><div class="row" style="gap:12px;flex-wrap:wrap"><input id="sr-q" class="grow" placeholder="Search items" style="min-width:200px" />
          ${hasBis ? html`<label class="row small" style="gap:6px;white-space:nowrap"><input type="checkbox" id="sr-all" />Show all items <span class="dim">(not just ${cname} BiS)</span></label>` : ''}</div>
          <div class="sr-pick">${bosses.map((b) => html`<div class="sr-boss" data-boss="${b}"><div class="small dim" style="margin:6px 0 2px">${b}</div>${ofBoss(b).map((i) => html`<label class="row sr-item" style="gap:6px" data-name="${i.name.toLowerCase()}" data-bis="${bisFor(i) ? 1 : 0}" ${i.token ? raw(`data-token="${i.id}"`) : i.token_id ? raw(`data-of="${i.token_id}"`) : ''}><input type="checkbox" value="${i.id}" ${chosen.has(i.id) ? 'checked' : ''} /><span class="item-ic sm"><img src="${i.icon ? `https://wow.zamimg.com/images/wow/icons/small/${i.icon}.jpg` : `/api/item-icon/${i.id}`}" alt="" loading="lazy" onerror="if(!this.dataset.f){this.dataset.f=1;this.src='/api/item-icon/${i.id}'}else{this.remove()}" /></span>${itemLink(i.id, i.name, i.quality, 'sr-name-link')}${i.token ? html`<span class="badge" title="Turns into your class's tier piece">Tier token</span>` : i.token_id ? html`<span class="small dim">drops as ${i.token_name}</span>` : ''}</label>`)}</div>`)}</div>
          <div class="small dim" id="sr-empty" hidden>Nothing matches.</div>
          <div class="small" id="sr-count"></div></div>`,
        footer: html`<button class="btn" data-close>Cancel</button><button class="btn primary" id="sr-save">Save</button>`,
      });
      // a token and a piece it turns into can't both be picked
      const tokenRule = () => {
        el.querySelectorAll('.sr-item[data-token]').forEach((t) => {
          const tid = t.dataset.token, tOn = t.querySelector('input').checked;
          const pieces = [...el.querySelectorAll(`.sr-item[data-of="${tid}"]`)];
          const pOn = pieces.some((p) => p.querySelector('input').checked);
          t.querySelector('input').disabled = pOn && !tOn;
          t.title = pOn && !tOn ? 'You picked a piece this token turns into: reserve one or the other' : '';
          for (const p of pieces) { const c = p.querySelector('input'); c.disabled = tOn && !c.checked; p.title = c.disabled ? 'You picked the token this piece drops as: reserve one or the other' : ''; }
        });
      };
      el.querySelectorAll('.sr-item input').forEach((c) => c.addEventListener('change', tokenRule)); tokenRule();
      // item names are Wowhead links for the tooltip; a click on one ticks its box rather than leaving the page
      el.querySelectorAll('.sr-name-link').forEach((a) => a.addEventListener('click', (e) => {
        e.preventDefault();
        const c = a.closest('.sr-item').querySelector('input');
        if (!c.disabled) { c.checked = !c.checked; c.dispatchEvent(new Event('change', { bubbles: true })); }
      }));
      const count = () => { const n = el.querySelectorAll('.sr-item input:checked').length; el.querySelector('#sr-count').innerHTML = `${n} of ${L.sr_count} chosen${n > L.sr_count ? ' <span class="red-t">(too many)</span>' : ''}`; };
      el.querySelectorAll('.sr-item input').forEach((c) => c.onchange = count); count();
      // search and the BiS filter (style.display, since the rows' flex layout overrides the hidden attribute)
      const filterItems = () => {
        const q = el.querySelector('#sr-q').value.trim().toLowerCase();
        const all = !hasBis || el.querySelector('#sr-all')?.checked || !!q; // a search looks through everything
        let shown = 0;
        el.querySelectorAll('.sr-boss').forEach((b) => {
          let n = 0;
          b.querySelectorAll('.sr-item').forEach((x) => {
            const on = (!q || x.dataset.name.includes(q)) && (all || x.dataset.bis === '1' || x.querySelector('input').checked);
            x.style.display = on ? '' : 'none'; if (on) n++;
          });
          b.style.display = n ? '' : 'none'; shown += n;
        });
        el.querySelector('#sr-empty').hidden = !!shown;
      };
      el.querySelector('#sr-q').oninput = filterItems;
      el.querySelector('#sr-all')?.addEventListener('change', filterItems);
      filterItems();
      el.querySelector('[data-close]').onclick = close;
      el.querySelector('#sr-save').onclick = async (e) => {
        busy(e.currentTarget);
        try {
          const items = [...el.querySelectorAll('.sr-item input:checked')].map((c) => Number(c.value));
          raid.loot = await api(`/raids/${raid.id}/softres`, { method: 'PUT', body: { character_id: mine.character_id, items } });
          toast(forOther ? `Saved ${mine.full_name}'s reserves` : 'Reserves saved'); close(); draw();
        } catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
      };
    }
  }

  // ---------------- My signup ----------------
  // flex: another spec of the class they could play if a role is short (raid leaders choose who plays it)
  const flexOpts = (specs, mainId, cur) => `<option value="">Nothing else (no flex)</option>${specs.filter((sp) => sp.id !== Number(mainId)).map((sp) => `<option value="${sp.id}" ${sp.id === cur ? 'selected' : ''}>${esc(sp.name)} · ${ROLE_META[sp.role].label}</option>`).join('')}`;
  function mySignupCard(r, mine) {
    if (state.me.role === 'pending') return html`<div class="card card-b muted">Your account is awaiting approval before you can sign up.</div>`;
    if (!myChars.length) return html`<div class="card my-signup"><div style="flex:1"><b>Want in?</b><div class="small muted">Add a character to sign up for this raid.</div></div><button class="btn primary" id="addchar">${icon('plus')}Add character</button></div>`;
    const sel = mine ? myChars.find((c) => c.id === mine.character_id) : myChars.find((c) => c.is_main) || myChars[0];
    const specs = classById(sel?.class_id)?.specs || [];
    const curSpec = mine?.spec_id || sel?.main_spec_id;
    const closed = !r.signups_open && !r.can_manage;
    return html`<div class="card">
      <div class="card-h"><h3 class="grow">Your signup</h3>
        ${mine ? html`<span class="badge ${STATUS_META[mine.status].badge}"><span class="dot"></span>${STATUS_META[mine.status].label}</span>
          ${mine.roster_state === 'roster' ? html`<span class="badge gold">${icon('check')}${groupLabel(mine.group_no)}</span>` : mine.roster_state === 'bench' ? html`<span class="badge">Bench</span>` : ''}` : html`<span class="badge">Not signed up</span>`}
      </div>
      <div class="card-b stack" style="gap:12px">
        ${closed ? html`<div class="small muted">${icon('lock', 'role-ic')} Signups are closed for this raid.</div>` : ''}
        <div class="row wrap">
          <select id="my-char" style="flex:1;min-width:170px" ${closed ? 'disabled' : ''}>${myChars.map((c) => html`<option value="${c.id}" ${sel?.id === c.id ? 'selected' : ''}>${c.full_name}${c.class_name ? ` · ${c.class_name}` : ''}</option>`)}</select>
          <select id="my-spec" style="flex:1;min-width:150px" ${closed ? 'disabled' : ''}>${specs.length ? specs.map((s) => html`<option value="${s.id}" ${curSpec === s.id ? 'selected' : ''}>${s.name} · ${ROLE_META[s.role].label}${s.id === sel.main_spec_id ? ' (main)' : s.id === sel.off_spec_id ? ' (off)' : ''}</option>`) : html`<option value="">Set a class first</option>`}</select>
        </div>
        <label class="row small" style="gap:8px;align-items:center"><span class="muted" style="white-space:nowrap">Can also play</span>
          <select id="my-flex" style="flex:1;min-width:150px" ${closed ? 'disabled' : ''}>${flexOpts(specs, curSpec, mine?.flex_spec_id)}</select></label>
        <input id="my-note" placeholder="Note for the raid leader (optional)" maxlength="200" value="${mine?.note || ''}" ${closed ? 'disabled' : ''} />
        <div class="row wrap">
          <div class="btn-group status-pick">${Object.entries(STATUS_META).map(([k, v]) => html`<button class="btn sm ${k} ${mine?.status === k ? 'on' : ''}" data-signup="${k}" ${closed ? 'disabled' : ''}>${v.label}</button>`)}</div>
          ${mine && !closed ? html`<button class="btn sm ghost right" id="withdraw">${icon('x')}Withdraw</button>` : ''}
        </div>
      </div></div>`;
  }
  function bindMySignup(mine) {
    view.querySelector('#addchar')?.addEventListener('click', () => characterModal({ onSaved: refresh }));
    const cs = view.querySelector('#my-char');
    cs?.addEventListener('change', () => {
      const c = myChars.find((x) => x.id === Number(cs.value));
      const specs = classById(c?.class_id)?.specs || [];
      view.querySelector('#my-spec').innerHTML = specs.map((s) => `<option value="${s.id}" ${s.id === c.main_spec_id ? 'selected' : ''}>${esc(s.name)} · ${ROLE_META[s.role].label}${s.id === c.main_spec_id ? ' (main)' : s.id === c.off_spec_id ? ' (off)' : ''}</option>`).join('') || '<option value="">Set a class first</option>';
      view.querySelector('#my-flex').innerHTML = flexOpts(specs, view.querySelector('#my-spec').value, null);
    });
    view.querySelector('#my-spec')?.addEventListener('change', (e) => {
      const c = myChars.find((x) => x.id === Number(cs.value));
      const f = view.querySelector('#my-flex'); const cur = Number(f.value) || null;
      f.innerHTML = flexOpts(classById(c?.class_id)?.specs || [], e.target.value, cur);
    });
    view.querySelectorAll('[data-signup]').forEach((b) => b.onclick = async () => {
      busy(b);
      try {
        const res = await api(`/raids/${id}/signup`, { method: 'POST', body: { character_id: Number(cs.value), spec_id: Number(view.querySelector('#my-spec').value) || null, flex_spec_id: Number(view.querySelector('#my-flex')?.value) || null, status: b.dataset.signup, note: view.querySelector('#my-note').value } });
        raid = { ...res, can_manage: raid.can_manage, signups_open: raid.signups_open };
        toast(b.dataset.signup === 'absent' ? 'Marked absent' : 'Signup saved');
        draw();
        if (res.notify_offer) offerNotifications(res.notify_offer);
      } catch (e) { toast(e.message, 'err'); busy(b, false); }
    });
    view.querySelector('#withdraw')?.addEventListener('click', async () => {
      try { raid = { ...(await api(`/raids/${id}/signup`, { method: 'DELETE' })), can_manage: raid.can_manage, signups_open: raid.signups_open }; toast('Signup withdrawn'); draw(); }
      catch (e) { toast(e.message, 'err'); }
    });
  }

  // ---------------- Companion addon: prepared upgrade sims and the import string ----------------
  let addonPoll = null;
  // ---------------- Readiness (raid managers) ----------------
  async function drawReadiness(t, data = null) {
    let d = data;
    if (!d) { try { d = await api(`/raids/${raid.id}/readiness`); } catch (e) { render(t, html`<div class="card empty">${e.message}</div>`); return; } }
    const checked = d.list.filter((x) => x.checked_at);
    const withIssues = d.list.filter((x) => x.issues?.length);
    const canDm = state.meta.bot_enabled;
    const last = checked.map((x) => x.checked_at).sort().pop();
    const toMessage = withIssues.filter((x) => x.can_dm && !x.notified_at).length;
    const cfg = d.config;
    render(t, html`<div class="card">
      <div class="card-h"><h3 class="grow">Gear check</h3>
        <span class="small dim">${last ? `Checked ${relTime(last.replace(' ', 'T') + 'Z')}` : 'Not checked yet'}${checked.length ? ` · ${withIssues.length} of ${checked.length} need something` : ''}</span>
        <button class="btn sm" id="rd-check">${icon('refresh')}Check gear now</button>
        ${canDm ? html`<button class="btn sm primary" id="rd-all" ${toMessage ? '' : 'disabled'}>${icon('discord')}Message ${toMessage || ''} on Discord</button>` : ''}</div>
      <div class="card-b small muted" style="padding-top:0">Checks each signed-up character on the armory: ${[cfg.empty && 'empty slots', cfg.enchants && `missing enchants (cloak, chest, wrists, hands, feet, weapon, shield${cfg.enchants_extra ? ', head, legs, shoulders' : ''})`, cfg.level && 'below level 60'].filter(Boolean).join(', ')}.
        ${cfg.dm ? `The bot messages players with problems ${cfg.dm_hours} hours before the raid.` : 'Automatic messages are off.'} Change this in Guild admin → Settings.</div>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Character</th><th>Gear</th><th></th></tr></thead>
        <tbody>${d.list.map((x) => html`<tr>
          <td><b style="color:${classColor({ class_id: x.class_id })}">${x.name}</b>${x.roster_state === 'bench' ? html` <span class="badge">Bench</span>` : ''}<br /><span class="small dim">${x.player || 'not on the site'}</span></td>
          <td>${x.error ? html`<span class="small dim">${x.error}</span>` : !x.issues ? html`<span class="small dim">Not checked</span>`
            : x.issues.length ? html`<div class="stack" style="gap:3px">${x.issues.map((i) => html`<span class="small ${i.kind === 'enchant' ? 'amber-t' : 'red-t'}">${i.text}</span>`)}</div>` : html`<span class="badge green">${icon('check')}Ready</span>`}</td>
          <td class="nowrap">${x.issues?.length && canDm ? (x.can_dm ? html`<button class="btn sm" data-dm="${x.character_id}">${x.notified_at ? 'Message again' : 'Message'}</button>${x.notified_at ? html`<div class="small dim">sent ${relTime(x.notified_at.replace(' ', 'T') + 'Z')}</div>` : ''}` : html`<span class="small dim">No Discord</span>`) : ''}</td>
        </tr>`)}</tbody></table></div></div>`);
    t.querySelector('#rd-check').onclick = async (e) => {
      busy(e.currentTarget);
      try { const r = await api(`/raids/${raid.id}/readiness/check`, { method: 'POST', body: { force: true } }); toast(`Checked ${r.checked} characters`); drawReadiness(t, r); }
      catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    };
    t.querySelector('#rd-all')?.addEventListener('click', async (e) => {
      busy(e.currentTarget);
      try { const r = await api(`/raids/${raid.id}/readiness/message`, { method: 'POST', body: {} }); toast(`Messaged ${r.sent}${r.closed ? `; ${r.closed} have DMs closed` : ''}`); drawReadiness(t, r); }
      catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    });
    t.querySelectorAll('[data-dm]').forEach((b) => b.onclick = async () => {
      busy(b);
      try { const r = await api(`/raids/${raid.id}/readiness/message`, { method: 'POST', body: { character_id: Number(b.dataset.dm) } }); toast('Sent'); drawReadiness(t, r); }
      catch (err) { toast(err.message, 'err'); busy(b, false); }
    });
  }

  // ---------------- Attendance (raid managers) ----------------
  async function drawAttendance(t) {
    let a;
    try { a = await api(`/raids/${raid.id}/attendance`); } catch (e) { render(t, html`<div class="card empty">${e.message}</div>`); return; }
    const LABEL = { present: 'Present', late: 'Late', left_early: 'Left early', standby: 'Standby', absent: 'Absent', excused: 'Excused' };
    const BADGE = { present: 'green', late: 'amber', left_early: 'amber', standby: 'blue', absent: 'red', excused: '' };
    // one line per person: everyone the addon saw, plus everyone signed up
    const byChar = new Map(a.rows.filter((x) => x.character_id).map((x) => [x.character_id, x]));
    const lines = a.rows.map((x) => ({ key: x.name, character_id: x.character_id, name: x.char_name ? `${x.char_name}${x.surname ? ` ${x.surname}` : ''}` : x.name, class_id: x.class_id, row: x }));
    for (const s of raid.signups) {
      if (byChar.has(s.character_id) || s.status === 'absent') continue;
      lines.push({ key: `c${s.character_id}`, character_id: s.character_id, name: s.full_name, class_id: s.class_id, row: null, signed: s.status, bench: s.roster_state === 'bench' });
    }
    const noShow = new Set(a.no_shows.map((n) => n.character_id));
    lines.sort((x, y) => x.name.localeCompare(y.name));
    const opts = (cur) => html`<option value="" ${cur ? '' : 'selected'}>${a.tracked ? 'Not seen' : 'Not recorded'}</option>${Object.entries(LABEL).map(([k, l]) => html`<option value="${k}" ${cur === k ? 'selected' : ''}>${l}</option>`)}`;
    render(t, html`<div class="grid g-2" style="align-items:start;grid-template-columns:2fr 1fr">
      <div class="card">
        <div class="card-h"><h3 class="grow">Attendance</h3>${a.tracked ? html`<span class="small dim">${a.rows.filter((x) => ['present', 'late', 'left_early'].includes(x.status)).length} in the raid${a.no_shows.length ? ` · ${a.no_shows.length} no-show${a.no_shows.length === 1 ? '' : 's'}` : ''}</span>` : ''}
          <button class="btn sm" id="att-all" title="Mark everyone on the roster present (for raids run without the addon)">${icon('check')}Roster was there</button></div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Player</th><th>In the raid</th><th>Status</th></tr></thead>
          <tbody>${lines.map((l) => html`<tr>
            <td><b style="color:${classColor({ class_id: l.class_id })}">${l.name}</b>${l.character_id ? '' : html` <span class="small dim">not on the site</span>`}
              ${noShow.has(l.character_id) ? html` <span class="badge red">No-show</span>` : ''}${l.bench ? html` <span class="badge">Bench</span>` : ''}</td>
            <td class="small dim">${l.row && (l.row.minutes || l.row.standby_minutes) ? `${l.row.minutes ? `${l.row.minutes} min` : ''}${l.row.standby_minutes ? `${l.row.minutes ? ' · ' : ''}${l.row.standby_minutes} min standby` : ''}` : '—'}
              ${l.row?.first_at && l.row.minutes ? html`<br />${new Date(l.row.first_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}–${new Date(l.row.last_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}</td>
            <td><select data-att="${l.key}" data-cid="${l.character_id || ''}" data-name="${l.row ? l.row.name : l.name}" style="width:auto;padding:5px 8px">${opts(l.row?.status)}</select>
              ${l.row?.manual ? html` <span class="small dim" title="Set by hand">✎</span>` : ''}</td>
          </tr>`)}</tbody></table></div>
      </div>
      <div class="card">
        <div class="card-h"><h3 class="grow">From the addon</h3></div>
        <div class="card-b stack" style="gap:10px">
          <div class="small muted">In game, the raid leader presses <b>Start raid</b> on the addon's DKP tab. It records who's in the raid every minute. After the raid, press <b>Upload</b> and paste the text here. Pasting it again is safe.</div>
          <textarea id="att-text" rows="4" placeholder="!NBL1!…"></textarea>
          <button class="btn primary" id="att-import">${icon('upload')}Import</button>
          <div class="small dim">Late = joined over ${state.meta.settings.attendance_late_min ?? 10} min after the start. Left early = gone over ${state.meta.settings.attendance_left_min ?? 20} min before the end. Change these in Guild admin → Settings.</div>
        </div>
      </div>
    </div>`);
    t.querySelectorAll('[data-att]').forEach((sel) => sel.onchange = async () => {
      try { await api(`/raids/${raid.id}/attendance`, { method: 'PUT', body: { character_id: sel.dataset.cid || null, name: sel.dataset.name, status: sel.value || null } }); toast('Saved'); drawAttendance(t); }
      catch (e) { toast(e.message, 'err'); }
    });
    t.querySelector('#att-all').onclick = async () => {
      const list = raid.signups.filter((s) => s.roster_state === 'roster' && !byChar.has(s.character_id)).map((s) => ({ character_id: s.character_id, status: 'present' }));
      if (!list.length) return toast('Everyone on the roster already has a status');
      try { await api(`/raids/${raid.id}/attendance`, { method: 'PUT', body: { list } }); toast(`${list.length} marked present`); drawAttendance(t); } catch (e) { toast(e.message, 'err'); }
    };
    t.querySelector('#att-import').onclick = async (e) => {
      busy(e.currentTarget);
      try {
        const r = await api('/dkp/import', { method: 'POST', body: { text: t.querySelector('#att-text').value } });
        if (r.raid_id && r.raid_id !== raid.id) toast('That upload is for a different raid; it was imported there.', 'err');
        else toast(`Imported${r.attendance ? ` attendance for ${r.attendance.total} players` : ''}${r.events ? `, ${r.events} point changes` : ''}`);
        drawAttendance(t);
      } catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    };
  }

  async function drawAddon(t) {
    clearTimeout(addonPoll);
    if (!t.isConnected) return;
    let a;
    try { a = await api(`/raids/${raid.id}/addon`); } catch (e) { render(t, html`<div class="card empty">${e.message}</div>`); return; }
    const st = a.status; const ex = a.export;
    const mgr = can('raid_leader') || raid.managers?.some((m) => m.id === state.me.id);
    const pct = st.total ? Math.round((st.done / st.total) * 100) : 0;
    const saved = ex.base64_length ? Math.round((1 - ex.length / (ex.base64_length + 5)) * 100) : 0;
    render(t, html`<div class="grid g-2" style="align-items:start">
      <div class="card">
        <div class="card-h"><h3 class="grow">Upgrade sims</h3>${st.running ? html`<span class="badge amber"><span class="dot"></span>Simming</span>` : st.prepared_at ? html`<span class="badge green">Ready</span>` : ''}</div>
        <div class="card-b stack" style="gap:10px">
          <div class="small muted">Sims every boss drop of this raid for each player who has it on a BiS list (their armory gear, with and without the item), so the addon can show who it helps and by how much. Healers get BiS ranks only.</div>
          ${st.running ? html`<div class="progress"><span style="width:${pct}%"></span></div><div class="small dim">${st.done} of ${st.total} sims done${st.errors ? ` · ${st.errors} couldn't run` : ''}. You can leave this page; it keeps going.</div>`
            : html`<div class="small">${st.prepared_at ? html`<b>${st.results}</b> results, prepared ${relTime(st.prepared_at)}${st.errors ? html` · <span class="dim">${st.errors} couldn't run</span>` : ''}` : html`<span class="dim">Not prepared yet.</span>`}</div>`}
          ${mgr ? html`<div><button class="btn ${st.prepared_at ? '' : 'primary'}" id="ax-prep" ${st.running ? 'disabled' : ''}>${icon('bolt')}${st.prepared_at ? 'Sim again' : 'Prepare upgrades'}</button></div>
            <div class="hint">Run it once the roster is set; it takes a few minutes. Run it again after gear changes.</div>` : ''}
        </div>
      </div>
      <div class="card">
        <div class="card-h"><h3 class="grow">Addon import string</h3><button class="btn sm" id="ax-copy">${icon('copy')}Copy</button></div>
        <div class="card-b stack" style="gap:10px">
          <textarea id="ax-text" readonly rows="6" style="font-family:ui-monospace,monospace;font-size:11.5px;word-break:break-all">${ex.text}</textarea>
          <div class="small dim">${ex.length.toLocaleString()} characters · ${ex.players} players · ${ex.items} items with ${ex.results} results · ${saved}% shorter than base64 (${ex.bytes.toLocaleString()} bytes packed to ${ex.compressed.toLocaleString()})</div>
          <div class="small muted">In game: <b>/nb</b> → <b>Import</b> tab → paste → <b>Import</b>. The string includes the roster with groups, teams, raid leader and assists, so <b>Invite team</b> and <b>Arrange groups</b> work straight away. With DKP on, it also carries the DKP rules and the balances you're allowed to see; the addon shares it with the guild by itself.</div>
          <div class="small"><a href="https://github.com/Dwank-P/nobodys-business/releases" target="_blank" rel="noopener">Get the addon ${icon('external')}</a></div>
        </div>
      </div></div>`);
    t.querySelector('#ax-copy').onclick = () => copyText(ex.text);
    t.querySelector('#ax-text').onclick = (e) => e.target.select();
    t.querySelector('#ax-prep')?.addEventListener('click', async (e) => {
      busy(e.currentTarget);
      try { await api(`/raids/${raid.id}/addon/prepare`, { method: 'POST', body: {} }); drawAddon(t); }
      catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    });
    if (st.running) addonPoll = setTimeout(() => drawAddon(t), 2500);
  }

  // ---------------- Raid night ----------------
  // The raid's bosses in order, each with its notes, loot (matched to this raid's players), gear sims and strategy board
  let nightBosses = null;
  async function drawNight(t) {
    if (!nightBosses) nightBosses = (await api('/bosses')).filter((b) => b.instance_id === raid.instance_id);
    if (!nightBosses.length) { render(t, html`<div class="card empty">${icon('crown')}<h3>No bosses for this raid yet</h3><p class="muted">A raid leader can add them under Strategy boards → Manage bosses & maps.</p></div>`); return; }
    const key = `rf-night-${raid.id}`;
    let cur = Number(sessionStorage.getItem(key)) || nightBosses[0].id;
    if (!nightBosses.some((b) => b.id === cur)) cur = nightBosses[0].id;
    const show = async (bid) => {
      cur = bid; sessionStorage.setItem(key, String(bid));
      t.querySelectorAll('[data-nb]').forEach((b) => b.classList.toggle('on', Number(b.dataset.nb) === bid));
      const box = t.querySelector('#nightboss');
      await bossPage(box, bid, { raid, onBoss: show });
    };
    render(t, html`<div class="boss-strip">${nightBosses.map((b, i) => html`<button class="btn sm ${b.id === cur ? 'on' : ''}" data-nb="${b.id}"><span class="dim">${i + 1}</span> ${b.name}</button>`)}</div><div id="nightboss"></div>`);
    t.querySelectorAll('[data-nb]').forEach((b) => b.onclick = () => show(Number(b.dataset.nb)));
    await show(cur);
  }

  // ---------------- Roster ----------------
  // a team's name: the one a raid leader gave it, or "Team n"
  const teamName = (t) => raid.team_labels?.[t - 1] || `Team ${t}`;
  // Teams: groups are numbered across teams, team t owns groups (t-1)*G+1 … t*G
  const perTeam = () => Math.ceil(raid.size / 5);
  const teamCount = () => Math.max(1, raid.team_count || 1);
  const groupLabel = (g) => (teamCount() > 1 ? `${teamName(Math.ceil(g / perTeam()))} · Group ${((g - 1) % perTeam()) + 1}` : `Group ${g}`);
  const chip = (s, { draggable = false, tools = false } = {}) => html`
    <div class="pchip" style="--cc:${classColor(s)}" data-sid="${s.id}" draggable="${draggable ? 'true' : 'false'}" title="${s.full_name} · ${s.is_pug ? `pug${s.guild ? ` <${s.guild}>` : ''}` : s.player_name || ''}${s.note ? `\n“${s.note}”` : ''}">
      ${roleIcon(s.role)}
      <div class="info"><span class="nm-row"><span class="nm">${s.lead_role === 'leader' ? html`<span class="lead-mark" title="Raid leader">👑</span>` : s.lead_role === 'assist' ? html`<span class="lead-mark" title="Assist">⭐</span>` : ''}${armoryName(s)}</span>${srShirt(s)}${gearScoreSlot(s.character_id)}</span><span class="sp">${s.is_pug ? html`<b class="pug-tag">PUG</b> ` : ''}${s.spec_name || 'No spec'} ${s.class_name || ''}${s.playing_flex ? html` <b class="flex-tag" title="Playing their flex spec; signed up as ${s.main_spec_name || 'their main'}">FLEX</b>` : ''}${s.flex_spec_name ? html` <span class="flex-alt" title="${s.playing_flex ? `Main spec: ${s.main_spec_name || '?'}` : `Can also play ${s.flex_spec_name}`}">↔${roleIcon(s.playing_flex ? s.main_role : s.flex_role)}</span>` : ''}${s.note ? ' · 💬' : ''}</span></div>
      <span class="st st-${s.status}" title="${STATUS_META[s.status].label}"></span>
      ${tools ? html`<div class="tools">
        ${s.roster_state !== 'bench' ? html`<button data-act="bench" title="Move to bench">${icon('bench')}</button>` : ''}
        ${s.roster_state !== 'pending' ? html`<button data-act="unassign" title="Back to signups">${icon('x')}</button>` : html`<button data-act="add" title="Add to roster">${icon('plus')}</button>`}
        ${s.flex_spec_name ? html`<button data-act="flex" title="${s.playing_flex ? `Play their main spec (${s.main_spec_name || '?'})` : `Play their flex spec (${s.flex_spec_name})`}">${icon('refresh')}</button>` : ''}
        <button data-act="menu" title="More">${icon('edit')}</button>
      </div>` : ''}
    </div>`;

  function drawRoster(t) {
    const r = raid;
    const mgr = r.can_manage;
    const G = perTeam(); const T = teamCount();
    const nGroups = G * T;
    const groups = Array.from({ length: nGroups }, (_, i) => r.signups.filter((s) => s.roster_state === 'roster' && s.group_no === i + 1).sort((a, b) => (a.position ?? 0) - (b.position ?? 0)));
    const pool = r.signups.filter((s) => s.roster_state === 'pending' && s.status !== 'absent');
    const bench = r.signups.filter((s) => s.roster_state === 'bench');
    const absent = r.signups.filter((s) => s.status === 'absent' && s.roster_state === 'pending');
    const orphan = r.signups.filter((s) => s.roster_state === 'roster' && (!s.group_no || s.group_no > nGroups));

    const groupHtml = (g, i) => {
      const roles = ROLES.map((ro) => g.filter((s) => s.role === ro).length);
      return html`<div class="group" data-group="${i + 1}">
        <div class="gh"><span>Group ${(i % G) + 1}</span><span class="row" style="gap:6px">${ROLES.map((ro, k) => roles[k] ? html`<span class="row" style="gap:2px">${roleIcon(ro)}${roles[k]}</span>` : '')}<span class="dim">${g.length}/5</span></span></div>
        <div class="slots">${g.map((s) => chip(s, { draggable: mgr, tools: mgr }))}${Array.from({ length: Math.max(0, 5 - g.length) }, () => html`<div class="slot-empty"></div>`)}</div>
      </div>`;
    };
    const groupsHtml = T === 1 ? html`<div class="groups">${groups.map(groupHtml)}</div>`
      : html`${Array.from({ length: T }, (_, t) => {
        const tg = groups.slice(t * G, (t + 1) * G); const all = tg.flat();
        const roles = ROLES.map((ro) => all.filter((s) => s.role === ro).length);
        const lead = all.find((s) => s.lead_role === 'leader');
        return html`<div class="team" id="team-${t + 1}"><div class="team-h"><h3>${teamName(t + 1)}${mgr ? html` <button class="btn sm icon ghost" data-team-rename="${t + 1}" title="Rename this team">${icon('edit')}</button>` : ''}${lead ? html` <span class="small muted" style="font-family:var(--font);font-weight:500">· 👑 ${lead.full_name}</span>` : ''}</h3>
            <span class="row small" style="gap:8px">${ROLES.map((ro, k) => html`<span class="row" style="gap:2px">${roleIcon(ro)}${roles[k]}</span>`)}<span class="dim">${all.length}/${r.size}</span></span></div>
          <div class="groups">${tg.map((g, i) => groupHtml(g, t * G + i))}</div></div>`;
      })}`;

    if (!mgr) {
      render(t, html`
        ${r.summary.counts.roster ? groupsHtml : html`<div class="card empty">${icon('users')}<h3>Roster not posted yet</h3><p>The raid leader will assign groups closer to raid time. Check the Signups tab to see who is coming.</p></div>`}
        ${bench.length ? html`<h3 class="mt" style="margin-bottom:10px">Bench</h3><div class="dropzone">${bench.map((s) => chip(s))}</div>` : ''}`);
      return;
    }

    const poolByRole = ROLES.map((ro) => [ro, pool.filter((s) => s.role === ro)]).filter(([, l]) => l.length);
    render(t, html`
      <div class="row wrap" style="margin-bottom:14px">
        <button class="btn primary sm" id="autofill" title="Suggests teams and groups from the signups: attendance, bench rotation and class buffs. You see it before anything changes.">${icon('wand')}Suggest roster</button>
        <button class="btn sm" id="addsignup">${icon('plus')}Add a character</button>
        <button class="btn sm" id="export">${icon('download')}Export</button>
        <button class="btn sm ghost" id="clear">${icon('refresh')}Clear roster</button>
        <span class="team-count" title="Split the signups into several teams, each a full ${r.size}-man raid">Teams
          <button class="btn sm icon ghost" id="teamless" ${T <= 1 ? 'disabled' : ''}>−</button><b>${T}</b><button class="btn sm icon ghost" id="teammore" ${T >= 8 ? 'disabled' : ''}>+</button></span>
        <span class="small dim right">Drag characters between signups, groups and the bench. Changes save instantly.</span>
      </div>
      <div class="roster-layout">
        <div class="card pool">
          <div class="card-h"><h3 class="grow">Signups</h3><span class="badge">${pool.length} unassigned</span></div>
          <div class="list dropzone-pool" data-zone="pending">
            ${poolByRole.length ? poolByRole.map(([ro, l]) => html`<div class="pool-section">${roleIcon(ro)}${ROLE_META[ro].plural} · ${l.length}</div>${l.map((s) => chip(s, { draggable: true, tools: true }))}`)
              : html`<div class="small muted" style="padding:14px;text-align:center">Everyone is placed. 🎉</div>`}
            ${orphan.map((s) => chip(s, { draggable: true, tools: true }))}
            ${absent.length ? html`<div class="pool-section">${icon('x', 'role-ic')}Absent · ${absent.length}</div>${absent.map((s) => chip(s, { tools: true }))}` : ''}
          </div>
        </div>
        <div class="stack" style="gap:16px">
          ${groupsHtml}
          <div><div class="row" style="margin-bottom:8px"><h3>Bench</h3><span class="small dim">${bench.length}</span></div>
            <div class="dropzone" data-zone="bench">${bench.length ? bench.map((s) => chip(s, { draggable: true, tools: true })) : html`<span class="small dim" style="padding:8px">Drop here to bench</span>`}</div></div>
        </div>
      </div>`);

    // Buttons
    const setTeams = async (n) => {
      const losing = r.signups.filter((x) => x.roster_state === 'roster' && x.group_no > n * G).length;
      if (losing && !(await confirmDialog(`Remove ${teamName(T)}?`, `${losing} player${losing === 1 ? '' : 's'} in ${teamName(T)} go back to the signups list.`, { danger: false, ok: 'Remove team' }))) return;
      try { raid = { ...(await api(`/raids/${id}/teams`, { method: 'PUT', body: { count: n } })), can_manage: true, signups_open: raid.signups_open }; toast(`${n} team${n === 1 ? '' : 's'}`); draw(); }
      catch (e) { toast(e.message, 'err'); }
    };
    // rename a team (blank goes back to "Team n")
    t.querySelectorAll('[data-team-rename]').forEach((b) => b.onclick = () => {
      const k = Number(b.dataset.teamRename);
      const { el, close } = modal({
        title: `Rename ${teamName(k)}`,
        body: html`<label class="field">Team name<input id="tn" maxlength="40" value="${raid.team_labels?.[k - 1] === `Team ${k}` ? '' : raid.team_labels?.[k - 1] || ''}" placeholder="Team ${k}" /><span class="hint">Shown on the roster, the signups list and the Discord posts. Leave it empty for "Team ${k}".</span></label>`,
        footer: html`<button class="btn" data-close>Cancel</button><button class="btn primary" id="tn-save">Save</button>`,
      });
      const inp = el.querySelector('#tn'); inp.focus(); inp.select();
      el.querySelector('[data-close]').onclick = close;
      const save = async () => {
        const names = Array.from({ length: T }, (_, i) => { const cur = raid.team_labels?.[i]; return cur && cur !== `Team ${i + 1}` ? cur : ''; });
        names[k - 1] = inp.value.trim();
        try { raid = { ...(await api(`/raids/${id}/teams`, { method: 'PUT', body: { names } })), can_manage: true, signups_open: raid.signups_open }; toast('Team renamed'); close(); draw(); }
        catch (e) { toast(e.message, 'err'); }
      };
      el.querySelector('#tn-save').onclick = save;
      inp.onkeydown = (e) => { if (e.key === 'Enter') save(); };
    });
    t.querySelector('#teamless').onclick = () => setTeams(T - 1);
    t.querySelector('#teammore').onclick = () => setTeams(T + 1);
    t.querySelector('#autofill').onclick = async (e) => {
      busy(e.currentTarget);
      let p;
      try { p = await api(`/raids/${id}/suggest`); } catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); return; }
      busy(e.currentTarget, false);
      const who = (x) => html`<div class="sg-p"><span style="color:${x.class_color || '#9aa0b0'}">${roleIcon(x.role)} ${x.name}</span>${x.note ? html` <span class="small gold-t">${x.note}</span>` : ''}</div>`;
      const { el, close } = modal({
        title: 'Suggested roster', wide: true,
        body: html`<div class="stack" style="gap:14px">
          <div class="small muted">Signed up first, then running late, then tentative. Within that: attendance${p.attendance_tracked ? '' : ' (none tracked yet)'}, people benched recently move up so the bench rotates, and no-shows move down. Each team gets your composition targets, and a benched player is swapped in to cover a missing class buff where possible.${r.summary.counts.roster ? html` <b>This replaces the current roster.</b>` : ''}</div>
          ${p.teams.map((tm) => html`<div>
            ${p.teams.length > 1 ? html`<h4 style="margin:0 0 6px">${teamName(tm.team)}</h4>` : ''}
            ${tm.missing_buffs.length ? html`<div class="small amber-t" style="margin-bottom:6px">No one for: ${tm.missing_buffs.join(', ')}</div>` : ''}
            <div class="sg-groups">${tm.groups.map((g, gi) => html`<div class="sg-group"><div class="small dim">Group ${gi + 1}</div>${g.map(who)}</div>`)}</div></div>`)}
          ${p.bench.length ? html`<div><h4 style="margin:0 0 6px">Bench</h4><div class="stack" style="gap:3px">${p.bench.map((b) => html`<div class="small"><span style="color:${b.class_color || '#9aa0b0'}">${b.name}</span> <span class="dim">· ${b.reason}</span></div>`)}</div></div>` : ''}
        </div>`,
        footer: html`<button class="btn" data-close>Cancel</button><button class="btn primary" id="sg-use">${icon('check')}Use this roster</button>`,
      });
      el.querySelector('[data-close]').onclick = close;
      el.querySelector('#sg-use').onclick = async (ev) => {
        busy(ev.currentTarget);
        try { raid = { ...(await api(`/raids/${id}/autofill`, { method: 'POST', body: {} })), can_manage: true, signups_open: raid.signups_open }; toast('Roster filled'); close(); draw(); }
        catch (err) { toast(err.message, 'err'); busy(ev.currentTarget, false); }
      };
    };
    t.querySelector('#clear').onclick = async () => {
      if (!(await confirmDialog('Clear roster?', 'Everyone goes back to the signup list. Signups are kept.', { ok: 'Clear' }))) return;
      raid = { ...(await api(`/raids/${id}/roster/clear`, { method: 'POST', body: {} })), can_manage: true, signups_open: raid.signups_open };
      draw();
    };
    t.querySelector('#export').onclick = exportRoster;
    t.querySelector('#addsignup').onclick = addSignupModal;

    // Chip tools
    t.querySelectorAll('.pchip .tools button').forEach((b) => b.onclick = async (e) => {
      e.stopPropagation();
      const sid = Number(b.closest('.pchip').dataset.sid);
      const s = raid.signups.find((x) => x.id === sid);
      if (b.dataset.act === 'menu') return signupMenu(s);
      if (b.dataset.act === 'flex') {
        try {
          raid = { ...(await api(`/signups/${s.id}`, { method: 'PATCH', body: { play_flex: !s.playing_flex } })), can_manage: true, signups_open: raid.signups_open };
          toast(`${s.full_name} now plays ${s.playing_flex ? s.main_spec_name || 'their main spec' : s.flex_spec_name}`); draw();
        } catch (err) { toast(err.message, 'err'); }
        return;
      }
      if (b.dataset.act === 'add') {
        const target = groupsWithRoom()[0];
        if (!target) return toast('All groups are full', 'err');
        return move(sid, { zone: 'roster', group: target, index: 99 });
      }
      move(sid, { zone: b.dataset.act === 'bench' ? 'bench' : 'pending' });
    });

    // Drag and drop
    t.querySelectorAll('.pchip[draggable=true]').forEach((el) => {
      el.addEventListener('dragstart', (e) => { dragging = Number(el.dataset.sid); el.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(dragging)); });
      el.addEventListener('dragend', () => { el.classList.remove('dragging'); dragging = null; t.querySelectorAll('.over').forEach((x) => x.classList.remove('over')); });
    });
    const zones = [...t.querySelectorAll('.group, [data-zone]')];
    zones.forEach((z) => {
      z.addEventListener('dragover', (e) => { if (dragging == null) return; e.preventDefault(); z.classList.add('over'); });
      z.addEventListener('dragleave', (e) => { if (!z.contains(e.relatedTarget)) z.classList.remove('over'); });
      z.addEventListener('drop', (e) => {
        e.preventDefault(); z.classList.remove('over');
        const sid = Number(e.dataTransfer.getData('text/plain')) || dragging;
        dragging = null;
        if (!sid) return;
        if (z.dataset.group) {
          const overChip = e.target.closest('.pchip');
          const chips = [...z.querySelectorAll('.pchip')];
          const index = overChip ? chips.indexOf(overChip) : chips.length;
          move(sid, { zone: 'roster', group: Number(z.dataset.group), index, swapWith: overChip ? Number(overChip.dataset.sid) : null });
        } else move(sid, { zone: z.dataset.zone });
      });
    });
  }

  function groupsWithRoom() {
    const n = perTeam() * teamCount();
    const out = [];
    for (let g = 1; g <= n; g++) if (raid.signups.filter((s) => s.roster_state === 'roster' && s.group_no === g).length < 5) out.push(g);
    return out;
  }

  // Compute and persist a new layout
  async function move(sid, { zone, group, index = 99, swapWith = null }) {
    const S = raid.signups.map((s) => ({ ...s }));
    const me = S.find((s) => s.id === sid);
    if (!me) return;
    const groupList = (g) => S.filter((s) => s.roster_state === 'roster' && s.group_no === g && s.id !== sid).sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    const from = { state: me.roster_state, group: me.group_no, pos: me.position };
    let swapped = false;

    if (zone === 'roster') {
      const list = groupList(group);
      if (list.length >= 5) {
        const other = swapWith && S.find((s) => s.id === swapWith);
        if (!other || other.id === sid) return toast(`Group ${group} is full. Drop onto a player to swap.`, 'err');
        // Swap: the other player takes my old spot, I take theirs
        const otherPos = other.position;
        if (from.state === 'roster') { other.group_no = from.group; other.position = from.pos; }
        else { other.roster_state = from.state; other.group_no = null; other.position = null; }
        me.roster_state = 'roster'; me.group_no = group; me.position = otherPos;
        swapped = true;
      } else {
        me.roster_state = 'roster'; me.group_no = group;
        list.splice(Math.min(index, list.length), 0, me);
        list.forEach((s, i) => { s.position = i; });
      }
    } else {
      me.roster_state = zone; me.group_no = null; me.position = null;
    }
    // Re-index the group we left
    if (from.state === 'roster' && from.group && !swapped) groupList(from.group).forEach((s, i) => { if (s.roster_state === 'roster' && s.group_no === from.group) s.position = i; });
    // each team is its own ${raid.size}-man raid, so only the team they went into is checked
    if (me.roster_state === 'roster' && me.group_no) {
      const G = perTeam(), team = Math.ceil(me.group_no / G);
      const inTeam = S.filter((s) => s.roster_state === 'roster' && s.group_no && Math.ceil(s.group_no / G) === team).length;
      const teams = raid.team_count || 1;
      if (inTeam > raid.size) toast(`${teams > 1 ? teamName(team) : 'The roster'} is over the ${raid.size}-man limit`, 'err');
    }
    if (me.status === 'absent' && zone === 'roster') toast(`${me.full_name} marked themselves absent`, 'err');

    // optimistic update
    raid.signups = S;
    recount();
    draw();
    try {
      const fresh = await api(`/raids/${id}/roster`, { method: 'PUT', body: { items: S.map((s) => ({ id: s.id, roster_state: s.roster_state, group_no: s.group_no, position: s.position })) } });
      raid = { ...fresh, can_manage: true, signups_open: raid.signups_open };
      draw();
    } catch (e) { toast(e.message, 'err'); await refresh(); }
  }

  function recount() {
    const c = { signed: 0, tentative: 0, late: 0, absent: 0, roster: 0, bench: 0 };
    for (const s of raid.signups) { c[s.status]++; if (s.roster_state === 'roster') c.roster++; if (s.roster_state === 'bench') c.bench++; }
    raid.summary.counts = c;
  }

  function signupMenu(s) {
    const cls = classById(s.class_id);
    const { el, close } = modal({
      title: s.full_name,
      body: html`<div class="stack" style="gap:14px">
        <div class="row"><span class="cls" style="color:${classColor(s)}">${s.class_name || 'Unknown class'}</span><span class="dim">· ${s.is_pug ? `pug${s.guild ? ` from <${s.guild}>` : ''}` : `played by ${s.player_name || 'unclaimed'}`}${s.discord_name ? ` (@${s.discord_name})` : ''}</span>
          <a class="btn sm right" href="${s.armory_url}" target="_blank" rel="noopener">${icon('external')}Armory</a></div>
        ${s.note ? html`<div class="card card-b small">“${s.note}”</div>` : ''}
        <div class="form-grid">
          <label class="field">Spec for this raid<select id="m-spec">${(cls?.specs || []).map((sp) => html`<option value="${sp.id}" ${sp.id === s.spec_id ? 'selected' : ''}>${sp.name} · ${ROLE_META[sp.role].label}</option>`)}</select></label>
          <label class="field">Flex spec<select id="m-flex"><option value="">None</option>${(cls?.specs || []).map((sp) => html`<option value="${sp.id}" ${sp.id === s.flex_spec_id ? 'selected' : ''}>${sp.name} · ${ROLE_META[sp.role].label}</option>`)}</select></label>
          <label class="field">Plays as<select id="m-play"><option value="0" ${!s.playing_flex ? 'selected' : ''}>Main spec</option><option value="1" ${s.playing_flex ? 'selected' : ''}>Flex spec</option></select>
            <span class="hint">Which spec counts in the roster and the role totals.</span></label>
          <label class="field">Status<select id="m-status">${Object.entries(STATUS_META).map(([k, v]) => html`<option value="${k}" ${k === s.status ? 'selected' : ''}>${v.label}</option>`)}</select></label>
          <label class="field full">In the raid<select id="m-lead">
            <option value="" ${!s.lead_role ? 'selected' : ''}>Player</option>
            <option value="leader" ${s.lead_role === 'leader' ? 'selected' : ''}>👑 Raid leader${teamCount() > 1 ? ' (of their team)' : ''}</option>
            <option value="assist" ${s.lead_role === 'assist' ? 'selected' : ''}>⭐ Assist</option></select>
            <span class="hint">Shows on the roster and the Discord posts. Each ${teamCount() > 1 ? 'team' : 'raid'} has one raid leader; picking a new one replaces the old.</span></label>
        </div>
        <div class="small dim">Signed up ${relTime(s.created_at)} via ${s.source}.</div>
      </div>`,
      footer: html`<button class="btn danger" id="m-del">${icon('trash')}Remove signup</button><span style="flex:1"></span><button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="m-save">Save</button>`,
    });
    el.querySelector('#m-save').onclick = async () => {
      try {
        raid = { ...(await api(`/signups/${s.id}`, { method: 'PATCH', body: { spec_id: Number(el.querySelector('#m-spec').value) || null, flex_spec_id: Number(el.querySelector('#m-flex').value) || null, play_flex: el.querySelector('#m-play').value === '1' && !!Number(el.querySelector('#m-flex').value), status: el.querySelector('#m-status').value, lead_role: el.querySelector('#m-lead').value } })), can_manage: true, signups_open: raid.signups_open };
        close(); draw();
      } catch (e) { toast(e.message, 'err'); }
    };
    el.querySelector('#m-del').onclick = async () => {
      try { raid = { ...(await api(`/signups/${s.id}`, { method: 'DELETE' })), can_manage: true, signups_open: raid.signups_open }; close(); toast('Signup removed'); draw(); }
      catch (e) { toast(e.message, 'err'); }
    };
  }

  async function addSignupModal() {
    const chars = await api('/characters?scope=all');
    const taken = new Set(raid.signups.map((s) => s.character_id));
    const avail = chars.filter((c) => !taken.has(c.id));
    const region = state.meta.settings.region;
    const { el, close } = modal({
      title: 'Add a character to this raid',
      body: html`<div class="stack">
        <div class="row">
          <div class="search" style="flex:1">${icon('search')}<input id="q" placeholder="Search characters, or type a name or armory link for a pug…" autocomplete="off" /></div>
          <select id="preg" style="width:80px" title="Armory region"><option value="us" ${region === 'us' ? 'selected' : ''}>US</option><option value="eu" ${region === 'eu' ? 'selected' : ''}>EU</option></select>
        </div>
        <div id="res" class="stack" style="gap:6px;max-height:42vh;overflow:auto"></div>
        <div id="arm"></div>
        <div class="small dim">Not on the site? Type their first name and surname (or paste an armory link) to add them as a pug, in the guild or not. Or <a href="#" id="newc">create a character</a> for a member.</div>
      </div>`,
    });
    const added = async (r) => { raid = { ...r, can_manage: true, signups_open: raid.signups_open }; close(); toast('Added to signups'); draw(); };
    const q = el.querySelector('#q');
    const res = el.querySelector('#res');
    const arm = el.querySelector('#arm');
    const norm = (t) => t.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    // a full name ("First Surname") or an armory link is something we can look up
    const lookupable = (t) => /armory\/character\//i.test(t) || norm(t).split(' ').length >= 2;

    const showSite = (term) => {
      const tq = norm(term);
      const list = avail.filter((c) => !tq || norm(c.full_name).includes(tq) || (c.owner_name || '').toLowerCase().includes(tq)).slice(0, 60);
      res.innerHTML = list.map((c) => html`<button class="pchip" style="--cc:${classColor(c)};cursor:pointer;text-align:left" data-cid="${c.id}">
          ${c.main_role ? roleIcon(c.main_role) : ''}<div class="info"><span class="nm">${c.full_name}</span><span class="sp">${c.main_spec_name || ''} ${c.class_name || ''} · ${c.is_pug ? 'pug' : c.owner_name || 'unclaimed'}</span></div></button>`.s).join('')
        || (tq && !lookupable(term) ? '<div class="small muted">No characters on the site match. Add their surname to look them up on the armory.</div>' : '');
      res.querySelectorAll('[data-cid]').forEach((b) => b.onclick = async () => {
        try { await added(await api(`/raids/${id}/signups`, { method: 'POST', body: { character_id: Number(b.dataset.cid) } })); }
        catch (e) { toast(e.message, 'err'); }
      });
      return list;
    };

    const specSel = (clsId, sel) => (classById(clsId)?.specs || []).map((sp) => html`<option value="${sp.id}" ${sp.id === sel ? 'selected' : ''}>${sp.name} · ${ROLE_META[sp.role].label}</option>`);
    let seq = 0;
    const lookup = async (term) => {
      const my = ++seq;
      arm.innerHTML = html`<div class="small muted">${icon('search', 'role-ic')} Looking up “${term}” on the armory…</div>`.s;
      let d;
      try { d = await api(`/armory/lookup?q=${encodeURIComponent(term)}&region=${el.querySelector('#preg').value}`); }
      catch (e) { if (my === seq) arm.innerHTML = html`<div class="small" style="color:var(--red)">${e.message}</div>`.s; return; }
      if (my !== seq) return; // they kept typing
      if (d.region) el.querySelector('#preg').value = d.region;
      const known = d.existing ? chars.find((c) => c.id === d.existing.id) : null;
      const inRaid = known && taken.has(known.id);
      if (known && !inRaid) { arm.innerHTML = ''; return; } // already listed above
      const clsId = known?.class_id || d.class_id || null;
      const cc = classById(clsId)?.color || '#999';
      const who = d.in_guild ? html`<span class="badge blue">In the guild</span>` : d.found ? html`<span class="badge amber">Pug</span>` : '';
      const info = d.found
        ? html`<div class="small muted">Level ${d.level ?? '?'} ${d.race || ''} ${d.class_name || ''}${d.spec_name ? ` · ${d.spec_name}` : ''}</div>
            <div class="small dim">${d.guild ? `<${d.guild}>` : 'No guild'}${d.item_level ? ` · ilvl ${d.item_level}` : ''}</div>`
        : html`<div class="small muted">${d.configured === false ? 'Armory lookups are off on this server, so pick the class yourself.' : `${d.error || 'Not found on the armory.'} You can still add them: pick the class.`}</div>`;
      arm.innerHTML = html`<div class="stack" style="gap:12px">
        <div class="small dim" style="text-transform:uppercase;letter-spacing:.05em">From the armory</div>
        <div class="lookup-preview">${portrait({ ...d, class_color: cc, full_name: `${d.name} ${d.surname}` })}
          <div style="flex:1;min-width:0"><div class="row" style="gap:8px;flex-wrap:wrap"><b style="color:${cc}">${d.name} ${d.surname}</b>${who}</div>${info}</div>
          <a class="btn sm" href="${d.armory_url}" target="_blank" rel="noopener">${icon('external')}Armory</a></div>
        ${inRaid ? html`<div class="small" style="color:var(--amber)">${icon('alert', 'role-ic')} Already in this raid.</div>` : html`
        <div class="form-grid">
          ${clsId ? '' : html`<label class="field">Class<select id="pcls"><option value="">Pick a class…</option>${state.meta.classes.map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select></label>`}
          <label class="field">Spec for this raid<select id="pspec">${clsId ? specSel(clsId, known?.main_spec_id || d.spec_id) : html`<option value="">Pick a class first</option>`}</select></label>
        </div>
        <div><button class="btn primary" id="padd">${icon('plus')}Add ${d.name} to the raid</button></div>`}</div>`.s;
      const pcls = arm.querySelector('#pcls');
      pcls?.addEventListener('change', () => { arm.querySelector('#pspec').innerHTML = pcls.value ? html`${specSel(Number(pcls.value))}`.s : '<option value="">Pick a class first</option>'; });
      arm.querySelector('#padd')?.addEventListener('click', async (e) => {
        if (pcls && !pcls.value) return toast('Pick their class first.', 'err');
        busy(e.currentTarget);
        try {
          await added(await api(`/raids/${id}/signups/pug`, { method: 'POST', body: {
            name: d.name, surname: d.surname, region: el.querySelector('#preg').value,
            class_id: pcls ? Number(pcls.value) : undefined, spec_id: Number(arm.querySelector('#pspec').value) || undefined } }));
        } catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
      });
    };

    // Search the site as you type; if a full name or link matches nobody on the site, look it up on the armory
    let timer = null;
    const update = (now = false) => {
      clearTimeout(timer);
      const term = q.value.trim();
      showSite(term);
      const exact = chars.find((c) => norm(c.full_name) === norm(term));
      if (!term || !lookupable(term) || exact) {
        seq++;
        arm.innerHTML = exact && taken.has(exact.id) ? html`<div class="small" style="color:var(--amber)">${icon('alert', 'role-ic')} ${exact.full_name} is already in this raid.</div>`.s : '';
        return;
      }
      timer = setTimeout(() => lookup(term), now ? 0 : 600);
    };
    q.addEventListener('input', () => update());
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); update(true); } });
    el.querySelector('#preg').addEventListener('change', () => update(true));
    el.querySelector('#newc').onclick = async (e) => {
      e.preventDefault(); close();
      const users = can('raid_leader') ? await api('/users') : null;
      characterModal({ users, forUserId: null, onSaved: addSignupModal });
    };
    showSite('');
    q.focus();
  }

  function exportRoster() {
    const n = perTeam() * teamCount();
    const lines = [`${raid.title} — ${fmtDate(raid.starts_at)}`, ''];
    for (let g = 1; g <= n; g++) {
      const l = raid.signups.filter((s) => s.roster_state === 'roster' && s.group_no === g).sort((a, b) => a.position - b.position);
      if (!l.length) continue;
      lines.push(`${groupLabel(g)}: ${l.map((s) => `${s.full_name} (${s.spec_name || s.class_name || '?'})`).join(', ')}`);
    }
    const bench = raid.signups.filter((s) => s.roster_state === 'bench');
    if (bench.length) lines.push('', `Bench: ${bench.map((s) => s.full_name).join(', ')}`);
    const text = lines.join('\n');
    const invites = raid.signups.filter((s) => s.roster_state === 'roster').map((s) => `/inv ${s.full_name}`).join('\n');
    const csv = ['group,name,class,spec,role,status,player'].concat(raid.signups.filter((s) => s.roster_state !== 'pending').map((s) =>
      [s.roster_state === 'bench' ? 'bench' : s.group_no ? groupLabel(s.group_no) : '', s.full_name, s.class_name, s.spec_name, s.role, s.status, s.player_name].map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))).join('\n');
    const { el } = modal({
      title: 'Export roster', wide: true,
      body: html`<div class="tabs" style="margin-bottom:12px"><a href="#" class="on" data-x="text">Discord post</a><a href="#" data-x="inv">Invite macro</a><a href="#" data-x="csv">CSV</a></div>
        <textarea id="out" style="min-height:280px;font-family:ui-monospace,monospace;font-size:12.5px" readonly>${text}</textarea>`,
      footer: html`<button class="btn" id="dl">${icon('download')}Download CSV</button><button class="btn primary" id="cp">${icon('copy')}Copy</button>`,
    });
    const out = el.querySelector('#out');
    const data = { text, inv: invites, csv };
    el.querySelectorAll('[data-x]').forEach((a) => a.onclick = (e) => { e.preventDefault(); el.querySelectorAll('[data-x]').forEach((x) => x.classList.toggle('on', x === a)); out.value = data[a.dataset.x]; });
    el.querySelector('#cp').onclick = () => copyText(out.value);
    el.querySelector('#dl').onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      a.download = `${raid.title.replace(/[^\w]+/g, '_')}_roster.csv`;
      a.click();
    };
  }

  // ---------------- Signups table ----------------
  function drawSignups(t) {
    const r = raid;
    const mgr = r.can_manage;
    const STATUS_ORDER = ['signed', 'late', 'tentative', 'absent'];
    const byStatusRole = (a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || ROLES.indexOf(a.role) - ROLES.indexOf(b.role);
    const byGroup = (a, b) => (a.group_no || 99) - (b.group_no || 99) || ROLES.indexOf(a.role) - ROLES.indexOf(b.role) || (a.position ?? 0) - (b.position ?? 0);
    const G = Math.ceil(r.size / 5); const T = r.team_count || 1;
    const active = r.signups.filter((s) => s.status !== 'absent');
    // sections: each team (by group), then not assigned yet, bench, absent
    const sections = [];
    if (r.summary.counts.roster) {
      for (let tm = 1; tm <= T; tm++) {
        const list = active.filter((s) => s.roster_state === 'roster' && Math.ceil(s.group_no / G) === tm).sort(byGroup);
        if (list.length || T === 1) sections.push({ title: T > 1 ? teamName(tm) : 'Roster', sub: `${list.length}/${r.size} rostered`, list, team: true });
      }
      const pool = active.filter((s) => s.roster_state !== 'roster' && s.roster_state !== 'bench').sort(byStatusRole);
      if (pool.length) sections.push({ title: 'Not assigned yet', sub: `${pool.length}`, list: pool, dim: false });
      const bench = active.filter((s) => s.roster_state === 'bench').sort(byStatusRole);
      if (bench.length) sections.push({ title: 'Bench', sub: `${bench.length}`, list: bench });
    } else {
      sections.push({ title: null, list: [...active].sort(byStatusRole) });
    }
    const absent = r.signups.filter((s) => s.status === 'absent');
    if (absent.length) sections.push({ title: 'Absent', sub: `${absent.length}`, list: absent, dim: true });

    const row = (s, sec) => html`<tr class="${sec.dim ? 'dimmed-row' : ''}">
        <td><span class="row" style="gap:8px"><span class="cls-dot" style="background:${classColor(s)}"></span><span style="color:${classColor(s)}">${armoryName(s, 'cname')}</span>${srShirt(s)}${gearScoreSlot(s.character_id)}${s.lead_role === 'leader' ? html`<span class="badge gold" title="Raid leader">${icon('crown')}</span>` : s.lead_role === 'assist' ? html`<span class="badge" title="Assist">Assist</span>` : ''}</span></td>
        <td><span class="row" style="gap:6px">${roleIcon(s.role)}${s.spec_name || '—'}</span></td>
        <td><span class="badge ${STATUS_META[s.status].badge}"><span class="dot"></span>${STATUS_META[s.status].label}</span></td>
        <td>${s.roster_state === 'roster' ? html`<span class="badge gold">${sec.team ? `Group ${((s.group_no - 1) % G) + 1}` : groupLabel(s.group_no)}</span>` : s.roster_state === 'bench' ? html`<span class="badge">Bench</span>` : html`<span class="dim">—</span>`}</td>
        <td>${s.is_pug ? html`<b class="pug-tag">PUG</b>${s.guild ? html` <span class="dim small">&lt;${s.guild}&gt;</span>` : ''}` : s.player_name || html`<span class="dim">unclaimed</span>`}${s.source === 'discord' ? html` <span class="discord" title="Signed up via Discord">${icon('discord', 'role-ic')}</span>` : ''}</td>
        <td class="small muted" style="max-width:220px">${s.note || ''}</td>
        <td class="small dim nowrap">${relTime(s.created_at)}</td>
        <td class="nowrap"><a class="btn sm icon ghost" href="${s.armory_url}" target="_blank" rel="noopener" title="Armory">${icon('external')}</a>${mgr ? html`<button class="btn sm icon ghost" data-menu="${s.id}" title="Edit">${icon('edit')}</button>` : ''}</td>
      </tr>`;
    render(t, r.signups.length ? html`<div class="card table-wrap"><table class="table signup-table">
      <thead><tr><th>Character</th><th>Spec</th><th>Status</th><th>${r.summary.counts.roster ? 'Group' : 'Roster'}</th><th>Player</th><th>Note</th><th>Signed</th><th></th></tr></thead>
      ${sections.map((sec) => html`<tbody class="${sec.team ? 'team-block' : ''}">
        ${sec.title ? html`<tr class="section-row ${sec.team ? 'team' : ''}"><td colspan="8"><span class="section-title">${sec.title}</span><span class="dim small">${sec.sub || ''}</span></td></tr>` : ''}
        ${sec.list.length ? sec.list.map((s) => row(s, sec)) : html`<tr><td colspan="8" class="small dim">Nobody yet.</td></tr>`}
      </tbody>`)}</table></div>`
      : html`<div class="card empty">${icon('users')}<h3>No signups yet</h3><p>Be the first, or share the Discord post with the guild.</p></div>`);
    t.querySelectorAll('[data-menu]').forEach((b) => b.onclick = () => signupMenu(raid.signups.find((s) => s.id === Number(b.dataset.menu))));
  }

  // ---------------- Composition ----------------
  function drawComp(t) {
    const r = raid;
    const scope = (s) => (r.summary.counts.roster ? s.roster_state === 'roster' : s.status !== 'absent');
    const list = r.signups.filter(scope);
    const byClass = state.meta.classes.map((c) => ({ c, list: list.filter((s) => s.class_id === c.id) })).filter((x) => x.list.length);
    const max = Math.max(1, ...byClass.map((x) => x.list.length));
    render(t, html`<div class="grid g-2">
      <div class="card"><div class="card-h"><h3 class="grow">Classes</h3><span class="small dim">${r.summary.counts.roster ? 'Rostered players' : 'All active signups'}</span></div>
        <div class="card-b class-mix">${byClass.length ? byClass.map(({ c, list: l }) => html`<div class="r"><span class="cls" style="color:${c.color}">${c.name}</span>
          <div class="bar"><span style="width:${(l.length / max) * 100}%;background:${c.color}"></span></div><span class="dim" style="text-align:right">${l.length}</span></div>`) : html`<span class="muted small">Nobody yet.</span>`}</div></div>
      <div class="card"><div class="card-h"><h3 class="grow">Specs by role</h3></div>
        <div class="card-b stack">${ROLES.map((ro) => {
          const l = list.filter((s) => s.role === ro);
          const specs = {};
          l.forEach((s) => { const k = `${s.spec_name || '?'} ${s.class_name || ''}`; specs[k] = specs[k] || { n: 0, color: classColor(s) }; specs[k].n++; });
          return html`<div><div class="row" style="gap:6px;font-weight:600;margin-bottom:6px">${roleIcon(ro)}${ROLE_META[ro].plural} <span class="dim">${l.length}</span></div>
            <div class="chips">${Object.entries(specs).map(([k, v]) => html`<span class="chip on" style="border-color:${v.color}55;color:${v.color}">${k} × ${v.n}</span>`)}${!l.length ? html`<span class="small dim">None</span>` : ''}</div></div>`;
        })}</div></div>
    </div>`);
  }

  // ---------------- Managers ----------------
  async function drawManagers(t) {
    const users = await api('/users');
    const ids = new Set(raid.managers.map((m) => m.id));
    const eligible = users.filter((u) => !ids.has(u.id) && u.role !== 'pending' && u.role !== 'pug' && !['raid_leader', 'admin', 'owner'].includes(u.role) && u.id !== raid.created_by);
    const activity = (await api('/activity?limit=200')).filter((a) => a.raid_id === raid.id).slice(0, 15);
    render(t, html`<div class="grid g-2">
      <div class="card"><div class="card-h"><h3 class="grow">Raid managers</h3></div>
        <div class="card-b stack">
          <div class="small muted">Raid leaders, admins and the site owner can manage every raid. Add members here to let them manage <b>this raid only</b>: signups, roster and Discord post.</div>
          <div class="row"><span class="badge gold">${icon('crown')}Creator</span> ${raid.creator_name}</div>
          ${raid.managers.map((m) => html`<div class="row"><span class="badge blue">Co-manager</span> ${m.display_name}<button class="btn sm ghost right" data-rm="${m.id}">${icon('x')}Remove</button></div>`)}
          <div class="row"><select id="mgr" style="flex:1"><option value="">Choose a member…</option>${eligible.map((u) => html`<option value="${u.id}">${u.display_name}</option>`)}</select><button class="btn" id="addmgr">${icon('plus')}Add</button></div>
        </div></div>
      <div class="card"><div class="card-h"><h3 class="grow">Raid history</h3></div><div class="card-b stack" style="gap:10px">${activity.length ? activity.map(activityRow) : html`<span class="small muted">No activity yet.</span>`}</div></div>
    </div>`);
    t.querySelector('#addmgr').onclick = async () => {
      const uid = Number(t.querySelector('#mgr').value);
      if (!uid) return;
      try { raid.managers = await api(`/raids/${id}/managers`, { method: 'POST', body: { user_id: uid } }); toast('Manager added'); draw(); }
      catch (e) { toast(e.message, 'err'); }
    };
    t.querySelectorAll('[data-rm]').forEach((b) => b.onclick = async () => {
      try { raid.managers = await api(`/raids/${id}/managers/${b.dataset.rm}`, { method: 'DELETE' }); draw(); }
      catch (e) { toast(e.message, 'err'); }
    });
  }

  function statusBadge(r) {
    if (r.status === 'cancelled') return html`<span class="badge red">Cancelled</span>`;
    if (r.status === 'completed') return html`<span class="badge">Completed</span>`;
    if (r.status === 'locked') return html`<span class="badge amber">${icon('lock')}Signups locked</span>`;
    if (!r.signups_open) return html`<span class="badge amber">Signups closed</span>`;
    return html`<span class="badge green"><span class="dot"></span>Signups open</span>`;
  }

  async function refresh() { await load(); draw(); }

  await load();
  draw();
  // Live updates (e.g. Discord signups) every 15s, paused while dragging or a modal is open
  poll = setInterval(async () => {
    if (dragging || document.querySelector('.modal-bg') || document.hidden) return;
    try {
      const fresh = await api(`/raids/${id}`);
      if (fresh.version !== raid.version) {
        raid = fresh;
        const focused = document.activeElement?.id;
        if (!['my-note', 'my-char', 'my-spec'].includes(focused)) draw();
      }
    } catch { /* ignore */ }
  }, 15000);
  return () => clearInterval(poll);
}
