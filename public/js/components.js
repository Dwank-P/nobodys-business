import { state, api, can, classById } from './store.js';
import { html, raw, icon, esc, confirmDialog, roleIcon, ROLE_META, STATUS_META, instanceBanner, fmtDate, modal, formData, busy, toast, toLocalInput, initials, itemLink, relTime } from './ui.js';

// ---------- Raid card ----------
// later: other upcoming dates of the same repeating raid, shown under the card instead of as separate cards
export function raidCard(r, later = null) {
  const s = r.summary;
  const signed = s.counts.signed + s.counts.late;
  const date = new Date(r.starts_at);
  const statusBadge = r.status === 'cancelled' ? html`<span class="badge red">Cancelled</span>`
    : r.status === 'locked' ? html`<span class="badge amber">${icon('lock')}Roster locked</span>`
      : r.status === 'completed' ? html`<span class="badge">Completed</span>` : '';
  const mine = r.my_signup ? html`<span class="badge ${STATUS_META[r.my_signup.status].badge}"><span class="dot"></span>${r.my_signup.roster_state === 'roster' ? 'In roster' : STATUS_META[r.my_signup.status].label}</span>` : '';
  return html`
    <a class="card raid-card ${instanceBanner(r.instance_short, r.instance_name || r.title)}" href="/raids/${r.id}" data-link>
      <div class="raid-banner">
        <div class="tag">${statusBadge}</div>
        <div class="inst">${r.instance_name || 'Raid'} · ${r.size}-man</div>
        <h3>${r.title}</h3>
      </div>
      <div class="body">
        <div class="when">
          <div class="datebox"><div class="m">${date.toLocaleString(undefined, { month: 'short' })}</div><div class="d">${date.getDate()}</div></div>
          <div style="flex:1;min-width:0">
            <div style="font-weight:600">${date.toLocaleString(undefined, { weekday: 'long' })} · ${date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</div>
            <div class="small muted">${signed} signed · ${s.counts.tentative} tentative · ${s.counts.roster}/${r.size * (r.team_count || 1)} rostered${(r.team_count || 1) > 1 ? ` · ${r.team_count} teams` : ''}</div>
          </div>
          ${mine}
        </div>
        ${compBar(s.roles, r)}
      </div>
      ${r.series ? html`<div class="series-foot" data-noclick>
        <span class="small">${icon('refresh')} Every ${r.series.every_days === 7 ? 'week' : r.series.every_days === 14 ? '2 weeks' : `${r.series.every_days} days`}</span>
        ${(later || []).slice(0, 4).map((x) => html`<span class="chip" data-go="/raids/${x.id}" title="${x.title}">${new Date(x.starts_at).toLocaleString(undefined, { day: 'numeric', month: 'short' })}</span>`)}
        ${later && later.length > 4 ? html`<span class="small dim">+${later.length - 4}</span>` : ''}
        ${can('raid_leader') ? html`<span class="chip ghost" data-series="${r.series.id}">Manage series</span>` : ''}
      </div>` : ''}
    </a>`;
}

export function compBar(roles, r) {
  const targets = { tank: r.target_tanks, healer: r.target_healers, melee: null, ranged: null };
  const dpsTarget = r.target_dps;
  return html`<div class="comp">${['tank', 'healer', 'melee', 'ranged'].map((role) => {
    const n = roles[role] || 0;
    const t = targets[role];
    return html`<div class="c"><div class="top">${roleIcon(role)}${ROLE_META[role].plural}</div>
      <div class="n">${n}${t != null ? html`<small> / ${t}</small>` : ''}</div></div>`;
  })}</div>
  <div class="small dim" style="margin-top:-4px">DPS ${roles.melee + roles.ranged} / ${dpsTarget}</div>`;
}

// ---------- Class / spec helpers ----------
export const classColor = (c) => c?.class_color || classById(c?.class_id)?.color || '#9aa0b0';

export function specOptions(classId, selected, { allowEmpty = true } = {}) {
  const cls = classById(Number(classId));
  const specs = cls?.specs || [];
  return raw((allowEmpty ? '<option value="">—</option>' : '') + specs.map((s) =>
    `<option value="${s.id}" ${Number(selected) === s.id ? 'selected' : ''}>${esc(s.name)} (${ROLE_META[s.role].label})</option>`).join(''));
}
export function classOptions(selected) {
  return raw('<option value="">Choose class…</option>' + state.meta.classes.map((c) =>
    `<option value="${c.id}" ${Number(selected) === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join(''));
}

export function portrait(c, size = '') {
  const cc = classColor(c);
  return html`<div class="char-portrait" style="--cc:${cc};${size}">${c.avatar_url ? html`<img src="${c.avatar_url}" alt="" loading="lazy" />` : initials(c.full_name || c.name)}</div>`;
}

// ---------- Character modal (add / edit, with armory lookup) ----------
export function characterModal({ char = null, onSaved, forUserId, users } = {}) {
  const editing = !!char;
  const region = char?.region || state.meta.settings.region;
  const body = html`
    <form id="cf" class="stack" style="gap:16px">
      ${editing ? '' : html`
        <div class="stack" style="gap:8px">
          <label class="field">Character name
            <div class="row">
              <div class="search" style="flex:1">${icon('search')}<input name="input" placeholder="First name and surname, e.g. Bank Meoff, or paste an armory link" autocomplete="off" required /></div>
              <select name="region" style="width:90px"><option value="us" ${region === 'us' ? 'selected' : ''}>US</option><option value="eu" ${region === 'eu' ? 'selected' : ''}>EU</option></select>
              <button type="button" class="btn" id="lookup">${icon('search')}Look up</button>
            </div>
          </label>
          <div class="hint">${state.meta.armory_enabled ? 'Look up pulls class, spec, level and guild from the Forever armory. Characters show up there from level 10, after logging out.' : 'Armory lookups are off on this server, so pick the class and spec yourself. The armory link still works.'}</div>
          <div id="guildpick" class="guild-pick" hidden></div>
          <div id="preview"></div>
        </div>`}
      <div class="form-grid">
        <label class="field">Class<select name="class_id" id="cls">${classOptions(char?.class_id)}</select></label>
        <label class="field">Main spec<select name="main_spec_id" id="ms">${specOptions(char?.class_id, char?.main_spec_id)}</select></label>
        <label class="field">Off spec<select name="off_spec_id" id="os">${specOptions(char?.class_id, char?.off_spec_id)}</select></label>
        ${users ? html`<label class="field">Owner<select name="user_id">
            <option value="">Unclaimed</option>
            ${users.filter((u) => u.role !== 'pending').map((u) => html`<option value="${u.id}" ${(char ? char.user_id : forUserId ?? state.me.id) === u.id ? 'selected' : ''}>${u.display_name}</option>`)}
          </select></label>` : html`<div></div>`}
        <label class="field full">Notes<input name="notes" value="${char?.notes || ''}" placeholder="Attunements, consumables, professions…" maxlength="500" /></label>
        <label class="check full"><input type="checkbox" name="is_main" ${char?.is_main ? 'checked' : ''} /> This is the main character</label>
      </div>
    </form>`;
  const { el, close } = modal({
    title: editing ? `Edit ${char.full_name}` : 'Add character',
    body,
    footer: html`<button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="save">${editing ? 'Save changes' : 'Add character'}</button>`,
  });
  const f = el.querySelector('#cf');
  const cls = el.querySelector('#cls');
  cls.addEventListener('change', () => {
    el.querySelector('#ms').innerHTML = specOptions(cls.value).s;
    el.querySelector('#os').innerHTML = specOptions(cls.value).s;
  });

  const lookupBtn = el.querySelector('#lookup');
  if (lookupBtn) {
    const doLookup = async () => {
      const q = f.input.value.trim();
      if (!q) return;
      busy(lookupBtn);
      try {
        const d = await api(`/armory/lookup?q=${encodeURIComponent(q)}&region=${f.region.value}`);
        const box = el.querySelector('#preview');
        if (d.region) f.region.value = d.region;
        const owned = d.existing && d.existing.user_id && d.existing.user_id !== state.me.id
          ? html`<div class="badge red" style="margin-top:6px">Already claimed by ${d.existing.owner}</div>` : '';
        if (d.found) {
          if (d.class_id) { cls.value = d.class_id; cls.dispatchEvent(new Event('change')); }
          if (d.spec_id) el.querySelector('#ms').value = d.spec_id;
          const cc = classById(d.class_id)?.color || '#999';
          box.innerHTML = html`<div class="lookup-preview">${portrait({ ...d, class_color: cc, full_name: `${d.name} ${d.surname}` })}
            <div style="flex:1"><div style="font-weight:700;color:${cc}">${d.name} ${d.surname}</div>
            <div class="small muted">Level ${d.level ?? '?'} ${d.race || ''} ${d.class_name || ''}${d.spec_name ? ` · ${d.spec_name}` : ''}</div>
            <div class="small dim">${d.guild ? `<${d.guild}>` : 'No guild'} · ${d.faction || ''}${d.item_level ? ` · ilvl ${d.item_level}` : ''}</div>${owned}</div>
            <a class="btn sm" href="${d.armory_url}" target="_blank" rel="noopener">${icon('external')}Armory</a></div>`.s;
        } else {
          box.innerHTML = html`<div class="lookup-preview"><div style="flex:1"><div style="font-weight:600">${d.name} ${d.surname}</div>
            <div class="small muted">${d.configured === false ? 'Armory lookup is not configured. Pick the class and spec below.' : d.error || 'Not found on the armory.'}</div>${owned}</div>
            <a class="btn sm" href="${d.armory_url}" target="_blank" rel="noopener">${icon('external')}Open armory</a></div>`.s;
        }
      } catch (e) { toast(e.message, 'err'); }
      busy(lookupBtn, false);
    };
    lookupBtn.addEventListener('click', doLookup);
    f.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doLookup(); } });

    // Pick from the guild's armory roster: characters not yet on the site, filtered as you type
    const pick = el.querySelector('#guildpick');
    api('/guild-roster').then((g) => {
      const free = (g.members || []).filter((m) => !m.on_site);
      if (!free.length) return;
      const drawPick = () => {
        const q = f.input.value.trim().toLowerCase();
        const list = free.filter((m) => !q || `${m.name} ${m.surname || ''}`.toLowerCase().includes(q)).slice(0, 8);
        pick.hidden = !list.length;
        pick.innerHTML = html`<div class="small dim" style="margin-bottom:6px">From ${g.guild ? `<${g.guild}>` : 'the guild'} on the armory${q ? '' : ` · ${free.length} not on the site yet, type to filter`}</div>
          <div class="guild-pick-list">${list.map((m) => html`<button type="button" class="guild-pick-row" data-pick="${m.name} ${m.surname || ''}">
            <span class="cls" style="color:${state.meta.classes.find((c) => c.name === m.class_name)?.color || 'inherit'}">${m.name} ${m.surname || ''}</span>
            <span class="small dim">${m.level ? `Level ${m.level}` : ''} ${m.class_name || ''}</span></button>`)}</div>`.s;
        pick.querySelectorAll('[data-pick]').forEach((b) => b.onclick = () => { f.input.value = b.dataset.pick.trim(); pick.hidden = true; doLookup(); });
      };
      f.input.addEventListener('input', drawPick);
      drawPick();
    }).catch(() => {});
  }

  el.querySelector('#lootmode')?.addEventListener('change', (e) => { const on = e.target.value === 'softres' || (!e.target.value && state.meta.settings.loot_default === 'softres'); el.querySelector('#srbox').hidden = !on; const rb = el.querySelector('#srrbox'); if (rb) rb.hidden = !on; });
  el.querySelector('#save').addEventListener('click', async (e) => {
    if (!f.reportValidity()) return;
    const d = formData(f);
    const body = { class_id: d.class_id || null, main_spec_id: d.main_spec_id || null, off_spec_id: d.off_spec_id || null, notes: d.notes, is_main: d.is_main };
    if ('user_id' in d) body.user_id = d.user_id ? Number(d.user_id) : null;
    if (!editing) { body.input = d.input; body.region = d.region; }
    busy(e.currentTarget);
    try {
      const saved = await api(editing ? `/characters/${char.id}` : '/characters', { method: editing ? 'PATCH' : 'POST', body });
      toast(editing ? 'Character updated' : `${saved.full_name} added`);
      close();
      onSaved?.(saved);
    } catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
  });
}

// ---------- Discord channel picker ----------
let channelCache = null; let channelAt = 0;
export async function loadChannels(force = false) {
  if (!state.meta.bot_enabled) return [];
  if (!channelCache || force || Date.now() - channelAt > 30e3) { channelCache = await api('/discord/channels').catch(() => []); channelAt = Date.now(); }
  return channelCache;
}
// Wires the small refresh buttons next to channel dropdowns: asks the bot to re-read Discord, then redraws the dropdown
export function bindChannelRefresh(root) {
  root.querySelectorAll('[data-chanrefresh]').forEach((btn) => btn.onclick = async (e) => {
    e.preventDefault();
    const field = btn.parentElement.querySelector('select, input');
    if (!field) return;
    btn.disabled = true; btn.classList.add('spin');
    try {
      channelCache = await api('/discord/channels/refresh', { method: 'POST', body: {} }); channelAt = Date.now();
      const tmp = document.createElement('div');
      tmp.innerHTML = channelPicker(field.name, field.value, channelCache, btn.dataset.chanrefresh).s;
      const next = tmp.querySelector('select, input');
      for (const a of ['class', 'style', 'id']) if (field.getAttribute(a)) next.setAttribute(a, field.getAttribute(a));
      for (const k of Object.keys(field.dataset)) next.dataset[k] = field.dataset[k];
      if (field.onchange) next.onchange = field.onchange;
      field.replaceWith(next);
      toast('Channel list refreshed from Discord');
    } catch (err) { toast(err.message, 'err'); }
    btn.disabled = false; btn.classList.remove('spin');
  });
}
// A dropdown plus a refresh button (for leaders); use bindChannelRefresh() after rendering
export function channelField(name, selected, channels, emptyLabel) {
  return html`<span class="chan-field">${channelPicker(name, selected, channels, emptyLabel)}${can('raid_leader') ? html`<button type="button" class="btn sm icon ghost" data-chanrefresh="${emptyLabel}" title="Refresh channels from Discord">${icon('refresh')}</button>` : ''}</span>`;
}
// Returns a <select> (or a plain ID box if the bot hasn't reported channels yet)
export function channelPicker(name, selected, channels, emptyLabel) {
  if (!channels.length) {
    return html`<input name="${name}" value="${selected || ''}" placeholder="Channel ID (bot hasn't listed channels yet)" inputmode="numeric" />`;
  }
  const groups = new Map();
  for (const c of channels) { const k = c.category || 'No category'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c); }
  const known = channels.some((c) => c.id === selected);
  return html`<select name="${name}">
    <option value="">${emptyLabel}</option>
    ${selected && !known ? html`<option value="${selected}" selected>Unknown channel (${selected})</option>` : ''}
    ${[...groups.entries()].map(([g, list]) => html`<optgroup label="${g}">${list.map((c) => html`<option value="${c.id}" ${c.id === selected ? 'selected' : ''} ${c.can_post ? '' : 'disabled'}># ${c.name}${c.can_post ? '' : ' (bot has no access)'}</option>`)}</optgroup>`)}
  </select>`;
}

// When the Discord signup post goes up: straight away, or N hours before the raid
const POST_WHEN = [['', 'Straight away'], [24, '1 day before'], [48, '2 days before'], [72, '3 days before'], [120, '5 days before'], [168, '1 week before']];
export function postWhenField(value) {
  const v = value === null || value === undefined || value === '' ? '' : Number(value);
  const known = POST_WHEN.some(([k]) => k === v);
  return html`<span class="row" style="gap:8px"><select name="post_before_hours" class="postwhen" style="flex:1">
      ${POST_WHEN.map(([k, l]) => html`<option value="${k}" ${k === v ? 'selected' : ''}>${l}</option>`)}
      <option value="custom" ${known ? '' : 'selected'}>Custom…</option></select>
    <span class="postcustom" ${known ? 'hidden' : ''}><input type="number" min="1" max="1440" value="${known ? 36 : v}" style="width:80px" data-hours /> hours before</span></span>`;
}
// reads the post-when field ("" = straight away)
function readPostWhen(root) {
  const sel = root.querySelector('.postwhen');
  if (!sel) return undefined;
  if (sel.value === 'custom') return Number(root.querySelector('[data-hours]').value) || 1;
  return sel.value === '' ? null : Number(sel.value);
}
export function bindPostWhen(root) {
  const sel = root.querySelector('.postwhen');
  if (sel) sel.onchange = () => { root.querySelector('.postcustom').hidden = sel.value !== 'custom'; };
}
export { readPostWhen };

// ---------- Raid create / edit modal ----------
// series: a repeating raid's parent (from GET /raid-series/:id). Editing it changes every upcoming date.
// soft reserve reminders: DMs to anyone signed up who hasn't picked all their reserves
export const SR_REMIND = [[0, 'No reminder'], [120, '2 hours before'], [360, '6 hours before'], [720, '12 hours before'], [1440, '1 day before'], [2880, '2 days before'], [4320, '3 days before']];
export const srWhen = (m) => (Number(m) ? (SR_REMIND.find(([x]) => x === Number(m))?.[1] || `${m} min before`) : 'none');

export async function raidModal({ raid = null, onSaved, series = null, start = null } = {}) {
  const channels = await loadChannels();
  const nowIso = new Date().toISOString();
  const firstUp = series ? (series.raids.find((x) => !x.series_custom && x.starts_at > nowIso) || series.raids.find((x) => x.starts_at > nowIso)) : null;
  if (series) raid = { ...series.template, starts_at: firstUp?.starts_at || series.next_start };
  const editing = !!raid;
  const inst = state.meta.instances;
  let def = new Date(); def.setDate(def.getDate() + ((3 - def.getDay() + 7) % 7 || 7)); def.setHours(20, 0, 0, 0);
  if (start) def = start;
  const sz = inst[0]?.size || 40;
  const tt = sz >= 40 ? 4 : sz >= 20 ? 3 : 2;
  const th = sz >= 40 ? 10 : sz >= 20 ? 5 : 3;
  const r = raid || { instance_id: inst[0]?.id, size: sz, starts_at: def.toISOString(), duration_min: 180, target_tanks: tt, target_healers: th, target_dps: sz - tt - th, signups_close_min: 0 };
  const body = html`
    <form id="rf" class="form-grid">
      <label class="field">Instance<select name="instance_id" id="inst">
        <option value="">Custom / other</option>
        ${inst.map((i) => html`<option value="${i.id}" data-size="${i.size}" ${r.instance_id === i.id ? 'selected' : ''}>${i.name} (${i.size})</option>`)}
      </select></label>
      <label class="field">Title<input name="title" id="title" value="${r.title || inst[0]?.name || ''}" required maxlength="100" /></label>
      <label class="field">${series ? 'Next date (sets the time for all)' : 'Start (your local time)'}<input type="datetime-local" name="starts_at" value="${toLocalInput(r.starts_at)}" required /></label>
      <label class="field">Duration (minutes)<input type="number" name="duration_min" min="30" max="720" step="15" value="${r.duration_min}" /></label>
      <label class="field">Raid size<input type="number" name="size" id="size" min="5" max="40" value="${r.size}" /></label>
      <label class="field">Close signups before start<select name="signups_close_min">
        ${[[0, 'Never (until locked)'], [30, '30 minutes'], [60, '1 hour'], [180, '3 hours'], [720, '12 hours'], [1440, '1 day']].map(([v, l]) => html`<option value="${v}" ${Number(r.signups_close_min) === v ? 'selected' : ''}>${l}</option>`)}
      </select></label>
      <div class="full"><div class="small muted" style="margin-bottom:6px">Target composition</div>
        <div class="row">
          <label class="field" style="flex:1"><span class="row" style="gap:6px">${roleIcon('tank')}Tanks</span><input type="number" name="target_tanks" id="tt" min="0" max="40" value="${r.target_tanks}" /></label>
          <label class="field" style="flex:1"><span class="row" style="gap:6px">${roleIcon('healer')}Healers</span><input type="number" name="target_healers" id="th" min="0" max="40" value="${r.target_healers}" /></label>
          <label class="field" style="flex:1"><span class="row" style="gap:6px">${roleIcon('melee')}${roleIcon('ranged')}DPS</span><input type="number" name="target_dps" id="td" min="0" max="40" value="${r.target_dps}" /></label>
        </div></div>
      <label class="field full">Description / notes<textarea name="description" placeholder="Consumables, strategy, loot rules, meeting point…">${r.description || ''}</textarea></label>
      ${(() => { const LOOT = { dkp: 'DKP bidding', roll: 'Rolls: main spec over off spec', softres: 'Soft reserve, then rolls', council: 'Loot council' };
        const def = LOOT[state.meta.settings.loot_default || 'roll'];
        return html`<label class="field">Loot rules<select name="loot_mode" id="lootmode"><option value="">Guild default (${def})</option>${Object.entries(LOOT).map(([k, l]) => html`<option value="${k}" ${r.loot_mode === k ? 'selected' : ''}>${l}</option>`)}</select></label>
        <label class="field" id="srbox" ${r.loot_mode === 'softres' || (!r.loot_mode && state.meta.settings.loot_default === 'softres') ? '' : 'hidden'}>Soft reserves each<select name="sr_count"><option value="">Guild default (${state.meta.settings.sr_default || 1})</option>${[1, 2, 3].map((n) => html`<option value="${n}" ${r.sr_count === n ? 'selected' : ''}>${n}</option>`)}</select></label>
        ${state.meta.bot_enabled ? html`<label class="field" id="srrbox" ${r.loot_mode === 'softres' || (!r.loot_mode && state.meta.settings.loot_default === 'softres') ? '' : 'hidden'}>Soft reserve reminder<select name="sr_remind_min"><option value="">Guild default (${srWhen(state.meta.settings.sr_remind_default_min || 0)})</option>
          ${SR_REMIND.map(([m, l]) => html`<option value="${m}" ${r.sr_remind_min === m ? 'selected' : ''}>${l}</option>`)}</select></label>` : ''}`; })()}
      ${state.meta.bot_enabled ? html`<label class="field">Discord reminder<select name="remind_min"><option value="">Guild default (${(() => { const m = state.meta.settings.remind_default_min ?? 60; return m ? (m >= 60 ? `${m / 60} h` : `${m} min`) + ' before' : 'none'; })()})</option>
        ${[[0, 'No reminder'], [15, '15 min before'], [30, '30 min before'], [60, '1 hour before'], [120, '2 hours before'], [360, '6 hours before'], [1440, '1 day before']].map(([m, l]) => html`<option value="${m}" ${r.remind_min === m ? 'selected' : ''}>${l}</option>`)}</select></label>` : ''}
      ${state.meta.bot_enabled ? html`
        <label class="field">Discord channel${channelField('discord_channel_id', r.discord_channel_id, channels, 'Default for this raid instance')}</label>
        <div class="field">${editing ? 'Signup post goes up' : html`<label class="check" style="margin:0"><input type="checkbox" name="post_to_discord" id="postdc" checked /> Post signups to Discord</label>`}
          ${postWhenField(editing || series ? r.post_before_hours : (state.meta.settings.post_before_hours ?? null))}</div>` : ''}
      ${series ? html`<label class="field">Repeats every<span class="row" style="gap:8px"><input type="number" name="every_days" min="1" max="90" value="${series.every_days}" style="width:90px" /> days</span></label>`
        : editing ? html`<label class="field">Status<select name="status">${['open', 'locked', 'completed', 'cancelled'].map((s) => html`<option value="${s}" ${r.status === s ? 'selected' : ''}>${s[0].toUpperCase() + s.slice(1)}</option>`)}</select></label>`
        : html`<div class="field full repeat-box">
            <label class="check"><input type="checkbox" name="repeat" id="rep" /> Repeat this raid</label>
            <div class="repeat-opts" id="repopts" hidden>
              <label class="inline">Every <input type="number" name="repeat_every_days" id="repdays" min="1" max="90" value="7" style="width:76px" /> days</label>
              <span class="chips">${[[7, 'Weekly'], [3, '3 days'], [5, '5 days'], [14, 'Fortnightly']].map(([n, l]) => html`<button type="button" class="btn sm ${n === 7 ? 'on' : ''}" data-days="${n}">${l}</button>`)}</span>
              <label class="inline"><select name="repeat_end" id="repend">
                <option value="ongoing">Keep going until I stop it</option>
                <option value="count">Stop after</option></select>
                <span id="repcountwrap" hidden><input type="number" name="repeat_count" min="2" max="52" value="4" style="width:76px" /> raids</span></label>
              <div class="hint" id="rephint">The next 4 raids are always on the calendar; a new one is added as each one passes. Stop it any time from a raid's edit window.</div>
            </div></div>`}
      ${series ? html`<div class="field full repeat-box">
          <div class="small muted">Changes here apply to every upcoming date. Dates whose time or notes you changed by hand keep their own time and notes. ${series.active ? 'New dates keep being added as each one passes.' : 'This raid no longer repeats; no new dates will be added.'}</div>
          <div class="series-dates">${series.raids.filter((x) => x.starts_at > nowIso).map((x) => html`<span class="series-date ${x.series_custom ? 'custom' : ''}" title="${x.series_custom ? 'Time or notes changed for this date' : ''}">
              <a href="/raids/${x.id}" data-link>${new Date(x.starts_at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</a>
              <span class="dim">${x.signup_count}/${x.size}</span>
              <button type="button" class="x" data-deldate="${x.id}" title="Delete just this date">${icon('x')}</button></span>`)}</div>
          ${(() => { const kept = series.raids.filter((x) => x.starts_at > nowIso && x.series_custom);
            return kept.length ? html`<label class="check small" style="margin:0"><input type="checkbox" name="reset_hand_edited" />
              Also bring back the ${kept.length === 1 ? 'date' : `${kept.length} dates`} changed by hand (${kept.map((x) => new Date(x.starts_at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })).join(', ')}): they get the series' time and notes</label>` : ''; })()}
          <div class="row" style="gap:8px;flex-wrap:wrap">
            ${series.active ? html`<button type="button" class="btn sm" id="stopseries">Stop repeating</button>` : ''}
            <button type="button" class="btn sm danger" id="delseries">${icon('trash')}Delete the series</button></div>
        </div>`
      : editing && r.series ? html`<div class="field full repeat-box row" style="flex-direction:row;align-items:center;gap:10px">
          <div class="small grow">${r.series.active ? `${icon('refresh')} Part of a raid that repeats every ${r.series.every_days} day${r.series.every_days === 1 ? '' : 's'}. Changes here only affect this date.` : 'Part of a raid that no longer repeats.'}</div>
          <button type="button" class="btn sm" id="editseries">Edit the whole series</button>
        </div>` : ''}
    </form>`;
  const { el, close } = modal({
    title: series ? 'Edit repeating raid' : editing ? 'Edit raid' : 'Schedule a raid',
    wide: true,
    body,
    footer: html`<button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="save">${series ? 'Save all upcoming dates' : editing ? 'Save raid' : 'Create raid'}</button>`,
  });
  bindChannelRefresh(el);
  bindPostWhen(el);
  const f = el.querySelector('#rf');
  const sync = () => { f.target_dps.value = Math.max(0, Number(f.size.value) - Number(f.target_tanks.value) - Number(f.target_healers.value)); };
  el.querySelector('#inst').addEventListener('change', (e) => {
    const opt = e.target.selectedOptions[0];
    if (opt.dataset.size) {
      const size = Number(opt.dataset.size);
      f.size.value = size;
      f.target_tanks.value = size >= 40 ? 4 : size >= 20 ? 3 : 2;
      f.target_healers.value = size >= 40 ? 10 : size >= 20 ? 5 : 3;
      if (!editing || !f.title.value) f.title.value = opt.textContent.replace(/\s*\(\d+\)$/, '');
      sync();
    }
  });
  ['size', 'target_tanks', 'target_healers'].forEach((n) => f[n].addEventListener('input', sync));
  const rep = el.querySelector('#rep');
  if (rep) {
    const days = el.querySelector('#repdays'); const end = el.querySelector('#repend');
    const hint = () => {
      const n = Number(days.value) || 7;
      el.querySelectorAll('[data-days]').forEach((b) => b.classList.toggle('on', Number(b.dataset.days) === n));
      el.querySelector('#repcountwrap').hidden = end.value !== 'count';
      el.querySelector('#rephint').textContent = end.value === 'count'
        ? `Schedules all of them now, ${n} day${n === 1 ? '' : 's'} apart.`
        : `Every ${n} day${n === 1 ? '' : 's'}. The next 4 raids are always on the calendar and a new one is added as each passes. Stop it any time from a raid's edit window.`;
      el.querySelector('#rephint').textContent += ' Discord only shows a signup post for the current date; the next one goes up after it, at the time set under "Post signups to Discord".';
    };
    rep.onchange = () => { el.querySelector('#repopts').hidden = !rep.checked; };
    el.querySelectorAll('[data-days]').forEach((b) => b.onclick = () => { days.value = b.dataset.days; hint(); });
    days.oninput = hint; end.onchange = hint; hint();
  }
  el.querySelector('#editseries')?.addEventListener('click', async () => { close(); await seriesModal(r.series.id, { onSaved }); });
  if (series) {
    el.querySelector('#stopseries')?.addEventListener('click', async (e) => {
      busy(e.currentTarget);
      try { await api(`/raid-series/${series.id}/stop`, { method: 'POST', body: {} }); toast('Stopped repeating; scheduled dates stay'); close(); onSaved?.(); }
      catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    });
    el.querySelector('#delseries').addEventListener('click', async () => {
      const up = series.raids.filter((x) => x.starts_at > nowIso).length;
      if (!(await confirmDialog('Delete the whole series?', `All ${up} upcoming dates of “${series.template.title}” and their signups will be removed, and it stops repeating. Past raids stay in the history.`, { ok: 'Delete series' }))) return;
      try { await api(`/raid-series/${series.id}`, { method: 'DELETE' }); toast('Series deleted'); close(); onSaved?.(); }
      catch (err) { toast(err.message, 'err'); }
    });
    el.querySelectorAll('[data-deldate]').forEach((b) => b.onclick = async () => {
      try { await api(`/raids/${b.dataset.deldate}`, { method: 'DELETE' }); b.closest('.series-date').remove(); toast('That date was removed'); }
      catch (err) { toast(err.message, 'err'); }
    });
  }
  el.querySelector('#save').addEventListener('click', async (e) => {
    if (!f.reportValidity()) return;
    const d = formData(f);
    d.starts_at = new Date(d.starts_at).toISOString();
    const btn = e.currentTarget;
    const when = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    // a series edit that moves the dates to another day: say so, since it moves every upcoming date
    if (series && firstUp) {
      const days = (new Date(d.starts_at) - new Date(firstUp.starts_at)) / 864e5;
      if (Math.abs(days) >= 0.5) {
        const n = Math.round(Math.abs(days));
        const ok = await confirmDialog('Move every date?', `This moves every upcoming date ${n} day${n === 1 ? '' : 's'} ${days > 0 ? 'later' : 'earlier'}: ${when(firstUp.starts_at)} becomes ${when(d.starts_at)}. To change only the time, keep the same date.`, { ok: 'Move them all' });
        if (!ok) return;
      }
    }
    // one date of a series moved by hand: it then keeps its own time when the series is edited, so offer the series instead
    if (!series && editing && raid.series_id && d.starts_at !== new Date(raid.starts_at).toISOString()) {
      const pick = await choiceDialog('Change just this date?', `This raid repeats. Changing only ${when(raid.starts_at)} means it keeps its own time from now on, even when the series is edited. To change the time for every week, edit the whole series instead.`, [
        { label: 'Edit the whole series', value: 'series' }, { label: 'Just this date', value: 'one', primary: true }]);
      if (!pick) return;
      if (pick === 'series') { close(); await seriesModal(raid.series_id, { onSaved }); return; }
    }
    d.instance_id = d.instance_id || null;
    if (state.meta.bot_enabled) d.post_before_hours = readPostWhen(el);
    busy(btn);
    try {
      const res = await api(series ? `/raid-series/${series.id}` : editing ? `/raids/${raid.id}` : '/raids', { method: editing ? 'PATCH' : 'POST', body: d });
      toast(series ? 'All upcoming dates updated' : editing ? 'Raid saved' : res.ids.length > 1 ? `${res.ids.length} raids scheduled` : 'Raid scheduled');
      close();
      onSaved?.(editing ? res : res.raid);
    } catch (err) { toast(err.message, 'err'); busy(btn, false); }
  });
}

export async function seriesModal(id, opts = {}) {
  const series = await api(`/raid-series/${id}`);
  return raidModal({ ...opts, series });
}

// Asks a question with several answers; resolves to the chosen value (or null if closed)
export function choiceDialog(title, message, choices) {
  return new Promise((resolve) => {
    let done = false;
    const { el, close } = modal({
      title,
      body: html`<p class="muted" style="margin:0">${message}</p>`,
      footer: html`<button class="btn ghost" data-close>Cancel</button>${choices.map((c, i) => html`<button class="btn ${c.danger ? 'danger' : c.primary ? 'primary' : ''}" data-choice="${i}">${c.label}</button>`)}`,
    });
    el.querySelectorAll('[data-choice]').forEach((b) => b.onclick = () => { done = true; close(); resolve(choices[Number(b.dataset.choice)].value); });
    const obs = new MutationObserver(() => { if (!el.isConnected) { obs.disconnect(); if (!done) resolve(null); } });
    obs.observe(document.getElementById('modal-root'), { childList: true });
  });
}

// Delete a raid; for a date in a series, ask whether it's just this date or the whole series
export async function deleteRaidFlow(r) {
  if (r.series_id) {
    const pick = await choiceDialog('Delete raid?', `“${r.title}” on ${new Date(r.starts_at).toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })} is part of a repeating raid.`, [
      { label: 'Just this date', value: 'one', primary: true },
      { label: 'The whole series', value: 'series', danger: true },
    ]);
    if (!pick) return false;
    if (pick === 'series') { await api(`/raid-series/${r.series_id}`, { method: 'DELETE' }); toast('Series deleted'); return 'series'; }
  } else if (!(await confirmDialog('Delete raid?', `“${r.title}” and its signups will be removed. This cannot be undone.`, { ok: 'Delete raid' }))) return false;
  await api(`/raids/${r.id}`, { method: 'DELETE' }); toast('Raid deleted');
  return 'one';
}

// Small editor for the calendar: move a date or change its notes without the full form
export function quickEditModal(r, { onSaved } = {}) {
  const { el, close } = modal({
    title: r.title,
    body: html`<form id="qf" class="form-grid">
      <label class="field">Start (your local time)<input type="datetime-local" name="starts_at" value="${toLocalInput(r.starts_at)}" required /></label>
      <label class="field">Status<select name="status">${['open', 'locked', 'completed', 'cancelled'].map((s) => html`<option value="${s}" ${r.status === s ? 'selected' : ''}>${s[0].toUpperCase() + s.slice(1)}</option>`)}</select></label>
      <label class="field full">Notes for this date<textarea name="description" rows="4">${r.description || ''}</textarea></label>
      ${r.series_id ? html`<div class="full small muted">${icon('refresh')} Part of a repeating raid. Changes here only affect this date.</div>` : ''}
    </form>`,
    footer: html`<button class="btn danger" id="qdel">${icon('trash')}Delete</button>
      ${r.series_id && can('raid_leader') ? html`<button class="btn" id="qseries">Edit series</button>` : ''}
      <a class="btn" href="/raids/${r.id}" data-link>Open raid</a><span style="flex:1"></span>
      <button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="qsave">Save</button>`,
  });
  const f = el.querySelector('#qf');
  el.querySelector('#qsave').onclick = async (e) => {
    if (!f.reportValidity()) return;
    const d = formData(f); d.starts_at = new Date(d.starts_at).toISOString();
    busy(e.currentTarget);
    try { await api(`/raids/${r.id}`, { method: 'PATCH', body: d }); toast('Saved'); close(); onSaved?.(); }
    catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
  };
  el.querySelector('#qdel').onclick = async () => {
    try { if (await deleteRaidFlow(r)) { close(); onSaved?.(); } } catch (err) { toast(err.message, 'err'); }
  };
  el.querySelector('#qseries')?.addEventListener('click', async () => { close(); await seriesModal(r.series_id, { onSaved }); });
}

export { can };

// ---------- gear scores (raid leaders and above) ----------
// 0-100 against the character's BiS list, from the best gear seen on them. Colour: red at 0, through orange to green at
// 50, then blue, then gold at 100. Put gearScoreSlot(characterId) next to a name; the scores fill in by themselves.
const GS_STOPS = [[0, [229, 72, 77]], [30, [240, 146, 58]], [50, [70, 196, 110]], [80, [78, 161, 243]], [92, [120, 140, 250]], [100, [245, 197, 66]]];
export function gearScoreColor(n) {
  const v = Math.max(0, Math.min(100, Number(n) || 0));
  for (let i = 1; i < GS_STOPS.length; i++) {
    const [a, ca] = GS_STOPS[i - 1]; const [b, cb] = GS_STOPS[i];
    if (v <= b) { const t = (v - a) / (b - a || 1); return `rgb(${ca.map((x, k) => Math.round(x + (cb[k] - x) * t)).join(',')})`; }
  }
  return 'rgb(245,197,66)';
}
export const gearScoreSlot = (characterId) => (characterId && can('raid_leader') ? html`<span class="gs-slot" data-gs="${characterId}"></span>` : '');
const gsCache = new Map(); // character id -> { score, at }
let gsPending = null;
async function fillGearScores() {
  if (!can('raid_leader')) return;
  const els = [...document.querySelectorAll('.gs-slot[data-gs]:not([data-done])')];
  if (!els.length) return;
  const ids = [...new Set(els.map((e) => Number(e.dataset.gs)))];
  const need = ids.filter((id) => !gsCache.has(id) || Date.now() - gsCache.get(id).at > 120e3);
  if (need.length) {
    try { const r = await api(`/gear-scores?ids=${need.join(',')}`); for (const id of need) gsCache.set(id, { score: r[id]?.score ?? null, at: Date.now() }); }
    catch { return; }
  }
  for (const e of els) {
    if (!e.isConnected) continue;
    e.dataset.done = '1';
    const sc = gsCache.get(Number(e.dataset.gs))?.score;
    e.innerHTML = sc === null || sc === undefined
      ? '<button class="gs-badge none" title="Gear score: not available yet (click for why)">–</button>'
      : `<button class="gs-badge" style="--gs:${gearScoreColor(sc)}" title="Gear score ${sc}/100 against their BiS list (click for the breakdown)">${sc}</button>`;
    e.querySelector('button').onclick = (ev) => { ev.preventDefault(); ev.stopPropagation(); gearScoreModal(Number(e.dataset.gs)); };
  }
}
if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
  const again = () => { clearTimeout(gsPending); gsPending = setTimeout(fillGearScores, 120); };
  const watch = () => ['root', 'modal-root'].forEach((id) => { const el = document.getElementById(id); if (el) new MutationObserver(again).observe(el, { childList: true, subtree: true }); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch); else watch();
}

export async function gearScoreModal(characterId, specId) {
  let d;
  try { d = await api(`/characters/${characterId}/gear-score${specId ? `?spec=${specId}` : ''}`); } catch (e) { toast(e.message, 'err'); return; }
  if (d.score !== null && d.score !== undefined && (d.spec_id === d.main_spec_id || d.spec_note)) gsCache.set(characterId, { score: d.score, at: Date.now() });
  const color = gearScoreColor(d.score ?? 0);
  const pct = (x) => `-${Number(x).toFixed(Number.isInteger(x) ? 0 : 1)}%`; // % behind the slot's best
  const status = (s) => (s.status === 'bis' ? html`<span class="gs-tag bis">BiS</span>`
    : s.status === 'alt' ? (s.position ? html`<span class="gs-tag alt" title="This list has no sim %s, so it's ranked by place: each place down counts as 0.5% behind">#${s.position} on the list</span>`
      : html`<span class="gs-tag alt" title="${s.delta}% behind the best for this slot">${pct(s.delta)}</span>`)
      : s.status === 'off-list' ? html`<span class="gs-tag off">Not on list</span>` : html`<span class="gs-tag off">Nothing seen</span>`);
  const { el, close } = modal({
    title: `Gear score: ${d.character.full_name}`, wide: true,
    body: html`<div class="stack" style="gap:12px">
      <div class="row" style="gap:16px;align-items:center;flex-wrap:wrap">
        ${d.score === null || d.score === undefined ? html`<div class="gs-big none">–</div>` : html`<div class="gs-big" style="--gs:${color}">${d.score}</div>`}
        <div class="grow stack" style="gap:4px">
          ${d.score === null || d.score === undefined ? html`<div>${d.reason}</div>` : html`<div><b>${d.gear_score}</b> for gear${d.enchant_score === null ? '' : html` · <b>${d.enchant_score}</b> for enchants`} <span class="dim small">(${d.enchant_score === null ? 'gear only' : `gear counts ${Math.round(d.rules.gear_weight * 100)}%, enchants ${Math.round((1 - d.rules.gear_weight) * 100)}%`})</span></div>`}
          ${d.spec_note ? html`<div class="small gold-text">${d.spec_note}</div>` : ''}
          <div class="small dim">Their best gear seen on the armory for this spec, against wowtbc.gg's list: an item equal to the slot's best (ties included) scores 100 and each 1% behind it costs ${d.rules?.penalty_per_pct ?? 25} points; items not on the list score 0. Lists without sim %s (healers) rank by place instead: each place down counts as 0.5% behind. ${d.checked_at ? `Gear last read ${relTime(d.checked_at)}.` : ''}</div>
        </div>
        <label class="field" style="margin:0">Spec<select id="gs-spec">${d.specs.map((s) => html`<option value="${s.id}" ${s.id === d.spec_id ? 'selected' : ''}>${s.name}${s.id === d.main_spec_id ? ' (main)' : ''}</option>`)}</select></label>
      </div>
      ${d.slots?.length ? html`<div class="table-wrap"><table class="table gs-table">
        <thead><tr><th>Slot</th><th>Best seen</th><th></th><th style="width:110px">Score</th><th>BiS</th><th>Enchant</th></tr></thead>
        <tbody>${d.slots.map((s) => html`<tr>
          <td class="small">${s.label}${s.two_hand ? html`<div class="dim">two-hander, counts twice</div>` : ''}</td>
          <td>${s.item ? html`${itemLink(s.item.id, s.item.name, s.item.quality)}${s.item.wearing ? '' : html`<div class="small dim">Not wearing it now</div>`}` : html`<span class="dim">–</span>`}</td>
          <td>${status(s)}</td>
          <td><div class="gs-bar"><span style="width:${s.score}%;background:${gearScoreColor(s.score)}"></span></div><span class="small">${s.score}</span></td>
          <td class="small">${s.status === 'bis' ? html`<span class="dim">✓</span>` : s.bis.map((b) => itemLink(b.id, b.name, b.quality)).reduce((a, x, i) => (i ? [...a, ', ', x] : [x]), [])}</td>
          <td class="small">${s.enchant ? (s.enchant.ok ? html`<span class="green-t">✓ ${s.enchant.want}</span>` : html`<span class="red-t">${s.enchant.have ? `${s.enchant.have}` : 'None'}</span><div class="dim">BiS: ${s.enchant.want}</div>`) : html`<span class="dim">–</span>`}</td>
        </tr>`)}</tbody></table></div>` : ''}
    </div>`,
  });
  el.querySelector('#gs-spec').onchange = (e) => { close(); gearScoreModal(characterId, Number(e.target.value)); };
}
