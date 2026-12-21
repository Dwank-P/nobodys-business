// DKP: standings, history, officer tools (give points, decay, import from the addon) and the rules the addon uses
import { api, state, can, loadMeta } from '../store.js';
import { html, render, icon, toast, busy, modal, confirmDialog, relTime, esc } from '../ui.js';

const ROLE_NAMES = { member: 'Members', raid_leader: 'Raid leaders', admin: 'Admins', owner: 'Owner only' };
const REASON = { on_time: 'On time', boss: 'Boss kill', raid_end: 'Raid end', interval: 'Time in raid', standby: 'Standby', zero_sum: 'Zero-sum share', item: 'Item', manual: 'Manual', decay: 'Decay', start: 'Starting points', reversal: 'Undo' };
const pts = (n) => (Math.round(n * 10) / 10).toLocaleString();
const signed = (n) => `${n > 0 ? '+' : ''}${pts(n)}`;

export async function dkpPage(view) {
  let tab = new URLSearchParams(location.search).get('tab') || 'standings';
  let d;
  let q = '';
  const picked = new Set();
  const load = async () => { d = await api('/dkp'); };
  await load();

  const draw = () => {
    const admin = can('admin');
    const tabs = [['standings', d.can_view_all ? 'Standings' : 'My points'], ['history', 'History'], ...(admin ? [['rules', 'Rules'], ['prices', 'Item prices']] : [])];
    render(view, html`
      <div class="page-head"><div><h1>DKP</h1><div class="sub">Points for raiding, spent on loot. Run in game by the companion addon; the rules here are sent to it.</div></div>
        <div class="actions">${d.can_manage ? html`
          <button class="btn sm" id="imp">${icon('upload')}Import from the addon</button>
          <button class="btn sm" id="decay">${icon('clock')}Decay…</button>
          <button class="btn sm primary" id="give">${icon('plus')}Give points</button>` : ''}</div></div>
      ${!d.config.enabled ? html`<div class="card card-b small muted" style="margin-bottom:12px">DKP is switched off. ${admin ? 'Turn it on under Rules.' : ''}</div>` : ''}
      <div class="tabs">${tabs.map(([k, l]) => html`<a href="?tab=${k}" class="${tab === k ? 'on' : ''}" data-tab="${k}">${l}</a>`)}</div>
      <div id="body"></div>`);
    view.querySelectorAll('[data-tab]').forEach((a) => a.onclick = (e) => { e.preventDefault(); tab = a.dataset.tab; history.replaceState({}, '', `/dkp?tab=${tab}`); draw(); });
    view.querySelector('#give')?.addEventListener('click', () => giveModal());
    view.querySelector('#decay')?.addEventListener('click', () => decayModal());
    view.querySelector('#imp')?.addEventListener('click', () => importModal());
    const body = view.querySelector('#body');
    if (tab === 'history') return drawHistory(body);
    if (tab === 'rules' && admin) return drawRules(body);
    if (tab === 'prices' && admin) return drawPrices(body);
    return drawStandings(body);
  };

  // ---------- standings ----------
  function drawStandings(t) {
    const list = d.accounts.filter((a) => !q || a.name.toLowerCase().includes(q) || a.characters.some((c) => c.full_name.toLowerCase().includes(q)));
    const charsLine = (a) => a.characters.slice(0, 6).map((c) => `<span style="color:${esc(c.class_color || '#ccc')}">${esc(c.full_name)}</span>`).join(', ') + (a.characters.length > 6 ? ` +${a.characters.length - 6}` : '');
    render(t, html`
      ${!d.can_view_all ? html`<div class="small muted" style="margin-bottom:10px">Only your own points are shown here.</div>` : html`
        <div class="row" style="gap:8px;margin-bottom:10px"><input id="q" placeholder="Search players or characters" value="${q}" style="max-width:320px" />
          ${d.can_manage ? html`<span class="small dim">${picked.size ? `${picked.size} selected` : 'Tick players to give them points'}</span>` : ''}</div>`}
      ${list.length ? html`<div class="card table-wrap"><table class="table dkp-table">
        <thead><tr>${d.can_manage ? html`<th style="width:28px"><input type="checkbox" id="all" /></th>` : ''}<th>#</th><th>Player</th><th class="num">Points</th><th class="num">Earned 30d</th><th class="num">Spent 30d</th><th class="num">Attendance 30d</th><th>Last change</th></tr></thead>
        <tbody>${list.map((a, i) => html`<tr data-acct="${a.key}" class="clickable ${d.mine.includes(a.key) ? 'mine' : ''}">
          ${d.can_manage ? html`<td><input type="checkbox" data-pick="${a.key}" ${picked.has(a.key) ? 'checked' : ''} /></td>` : ''}
          <td class="dim">${i + 1}</td>
          <td><b style="color:${a.main.class_color || '#ddd'}">${a.name}</b>${a.main.is_pug ? html` <b class="pug-tag">PUG</b>` : ''}<div class="small dim"><span class="alts"></span></div></td>
          <td class="num"><b class="${a.balance < 0 ? 'neg' : ''}" style="font-size:15px">${pts(a.balance)}</b></td>
          <td class="num small">${a.earned30 ? `+${pts(a.earned30)}` : '—'}</td>
          <td class="num small">${a.spent30 ? `−${pts(a.spent30)}` : '—'}</td>
          <td class="num small">${a.attendance30 == null ? '—' : `${a.attendance30}%`}</td>
          <td class="small dim">${a.last ? relTime(a.last) : 'never'}</td></tr>`)}</tbody></table></div>`
        : html`<div class="card empty">${icon('users')}<h3>No points yet</h3><p>${d.can_manage ? 'Give points here, or run a raid with the addon and import its log.' : 'Raid with the guild to earn some.'}</p></div>`}`);
    // fill the character lists (built as HTML strings for the class colours)
    t.querySelectorAll('tr[data-acct]').forEach((tr) => { const a = d.accounts.find((x) => x.key === tr.dataset.acct); tr.querySelector('.alts').innerHTML = charsLine(a); });
    t.querySelector('#q')?.addEventListener('input', (e) => { q = e.target.value.toLowerCase(); drawStandings(t); t.querySelector('#q').focus(); t.querySelector('#q').setSelectionRange(q.length, q.length); });
    t.querySelectorAll('[data-pick]').forEach((c) => {
      c.onclick = (e) => e.stopPropagation();
      c.onchange = () => { if (c.checked) picked.add(c.dataset.pick); else picked.delete(c.dataset.pick); draw(); };
    });
    t.querySelector('#all')?.addEventListener('change', (e) => { list.forEach((a) => (e.target.checked ? picked.add(a.key) : picked.delete(a.key))); draw(); });
    t.querySelectorAll('tr[data-acct]').forEach((tr) => tr.onclick = () => historyModal(d.accounts.find((a) => a.key === tr.dataset.acct)));
  }

  // ---------- history ----------
  async function drawHistory(t) {
    if (!d.can_view_all) {
      const rows = await api('/dkp/history');
      render(t, historyTable(rows));
      return;
    }
    render(t, html`<div class="card table-wrap"><table class="table">
      <thead><tr><th>When</th><th>What</th><th class="num">Points</th><th>Who</th><th>By</th><th></th></tr></thead>
      <tbody>${d.events.map((e) => html`<tr class="${e.reverted || e.kind === 'reversal' ? 'dimmed-row' : ''}">
        <td class="small dim nowrap">${relTime(e.at)}</td>
        <td>${eventLabel(e)}${e.raid_title ? html`<div class="small dim">${e.raid_title}</div>` : ''}</td>
        <td class="num"><b class="${e.amount < 0 ? 'neg' : 'pos'}">${signed(e.amount)}</b></td>
        <td class="small" style="max-width:320px">${e.n > 4 ? html`${e.n} players <span class="dim" title="${e.names}">(${e.names.split(', ').slice(0, 3).join(', ')}…)</span>` : e.names}</td>
        <td class="small dim">${e.by_name || (e.source === 'addon' ? 'addon' : 'site')}${e.source === 'addon' ? html` <span class="badge">addon</span>` : ''}</td>
        <td>${d.can_manage && !e.reverted && e.kind !== 'reversal' ? html`<button class="btn sm ghost" data-undo="${e.uid}">Undo</button>` : e.reverted ? html`<span class="small dim">undone</span>` : ''}</td>
      </tr>`)}</tbody></table></div>
      ${!d.events.length ? html`<div class="card empty"><h3>Nothing yet</h3></div>` : ''}`);
    t.querySelectorAll('[data-undo]').forEach((b) => b.onclick = async () => {
      if (!(await confirmDialog('Undo this?', 'Everyone affected gets the points back (or loses them). It shows in the history as an undo.', { ok: 'Undo' }))) return;
      try { await api(`/dkp/revert/${encodeURIComponent(b.dataset.undo)}`, { method: 'POST', body: {} }); toast('Undone'); await load(); draw(); }
      catch (e) { toast(e.message, 'err'); }
    });
  }
  const eventLabel = (e) => {
    if (e.reason === 'item' && e.item_id) return html`<a href="https://www.wowhead.com/classic/item=${e.item_id}" target="_blank" rel="noopener" data-wowhead="item=${e.item_id}" class="q${e.item_quality ?? 4}">${e.item_name || `Item ${e.item_id}`}</a>${e.note ? html` <span class="small dim">${e.note}</span>` : ''}`;
    const base = REASON[e.reason] || e.reason;
    return html`${e.boss ? `${e.boss}` : base}${e.reason === 'standby' ? html` <span class="small dim">(standby${e.note ? `: ${e.note}` : ''})</span>` : e.note && e.reason !== 'item' ? html` <span class="small dim">${e.note}</span>` : ''}`;
  };
  const historyTable = (rows) => html`<div class="card table-wrap"><table class="table">
    <thead><tr><th>When</th><th>Character</th><th>What</th><th class="num">Points</th></tr></thead>
    <tbody>${rows.map((r) => html`<tr class="${r.reverted || r.kind === 'reversal' ? 'dimmed-row' : ''}"><td class="small dim nowrap">${relTime(r.at)}</td>
      <td style="color:${r.class_color || '#ddd'}">${r.name}</td><td>${eventLabel(r)}${r.raid_title ? html`<div class="small dim">${r.raid_title}</div>` : ''}</td>
      <td class="num"><b class="${r.amount < 0 ? 'neg' : 'pos'}">${signed(r.amount)}</b></td></tr>`)}</tbody></table></div>
    ${!rows.length ? html`<div class="card empty"><h3>Nothing yet</h3></div>` : ''}`;
  async function historyModal(a) {
    const rows = await api(`/dkp/history?account=${encodeURIComponent(a.key)}`);
    modal({ title: `${a.name} · ${pts(a.balance)} points`, wide: true, body: historyTable(rows) });
  }

  // ---------- officer tools ----------
  function giveModal() {
    const who = d.accounts.filter((a) => picked.has(a.key));
    const { el, close } = modal({ title: 'Give or take points', body: html`<div class="stack" style="gap:10px">
      <div class="small">${who.length ? html`To <b>${who.length}</b>: ${who.map((a) => a.name).join(', ')}` : html`<span class="muted">Tick players in the standings first, or pick below.</span>`}</div>
      ${!who.length ? html`<label class="field">Players<select id="gw" multiple size="8">${d.accounts.map((a) => html`<option value="${a.key}">${a.name} (${pts(a.balance)})</option>`)}</select></label>` : ''}
      <div class="row" style="gap:10px"><label class="field" style="width:140px">Points<input id="ga" type="number" step="0.5" placeholder="e.g. 10 or -5" /></label>
      <label class="field grow">Reason<input id="gr" maxlength="200" placeholder="e.g. Helped with attunements" /></label></div></div>`,
      footer: html`<button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="go">Save</button>` });
    el.querySelector('#go').onclick = async (e) => {
      const keys = who.length ? who.map((a) => a.key) : [...el.querySelectorAll('#gw option:checked')].map((o) => o.value);
      busy(e.currentTarget);
      try {
        const r = await api('/dkp/adjust', { method: 'POST', body: { accounts: keys, amount: Number(el.querySelector('#ga').value), note: el.querySelector('#gr').value } });
        toast(`Saved for ${r.rows}`); picked.clear(); close(); await load(); draw();
      } catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    };
  }
  function decayModal() {
    const { el, close } = modal({ title: 'Decay', wide: true, body: html`<div class="stack" style="gap:10px">
      <div class="small muted">Everyone loses a share of their points, so points from long ago matter less. ${d.config.decay.schedule !== 'off' ? `It also runs by itself ${d.config.decay.schedule}.` : 'You can also schedule it under Rules.'} ${d.last_decay ? `Last decay ${relTime(d.last_decay)}.` : ''}</div>
      <div class="row" style="gap:10px;align-items:end"><label class="field" style="width:120px">Percent<input id="dp" type="number" min="0" max="100" value="${d.config.decay.percent}" /></label>
        <button class="btn" id="pv">Preview</button></div><div id="out"></div></div>`,
      footer: html`<button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="run" disabled>Apply decay</button>` });
    const pct = () => Number(el.querySelector('#dp').value);
    el.querySelector('#pv').onclick = async () => {
      const r = await api('/dkp/decay', { method: 'POST', body: { preview: true, percent: pct() } });
      el.querySelector('#out').innerHTML = html`${r.changes.length ? html`<div class="table-wrap" style="max-height:300px"><table class="table"><thead><tr><th>Player</th><th class="num">Before</th><th class="num">After</th><th class="num">Change</th></tr></thead>
        <tbody>${r.changes.map((c) => html`<tr><td>${c.name}</td><td class="num">${pts(c.before)}</td><td class="num">${pts(c.after)}</td><td class="num neg">${pts(c.delta)}</td></tr>`)}</tbody></table></div>` : html`<div class="small dim">Nobody's points would change.</div>`}`.s;
      el.querySelector('#run').disabled = !r.changes.length;
    };
    el.querySelector('#run').onclick = async (e) => {
      busy(e.currentTarget);
      try { const r = await api('/dkp/decay', { method: 'POST', body: { percent: pct() } }); toast(`${r.percent}% decay applied to ${r.changes.length}`); close(); await load(); draw(); }
      catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    };
  }
  function importModal() {
    const { el, close } = modal({ title: 'Import from the addon', wide: true, body: html`<div class="stack" style="gap:10px">
      <div class="small muted">In game: <b>/nb</b> → <b>DKP</b> → <b>Upload</b>, press Ctrl+C, then paste here. Importing the same log twice is safe: nothing counts twice. Other managers' logs can be imported too.</div>
      <textarea id="lt" rows="6" style="font-family:ui-monospace,monospace;font-size:11.5px;word-break:break-all" placeholder="!NBL1!…"></textarea><div id="res"></div></div>`,
      footer: html`<button class="btn ghost" data-close>Close</button><button class="btn primary" id="go">Import</button>` });
    el.querySelector('#go').onclick = async (e) => {
      busy(e.currentTarget);
      try {
        const r = await api('/dkp/import', { method: 'POST', body: { text: el.querySelector('#lt').value } });
        el.querySelector('#res').innerHTML = html`<div class="badge green">${r.events} changes imported${r.recorder ? ` from ${r.recorder}` : ''}: ${r.rows} point entries${r.duplicates ? `, ${r.duplicates} already here` : ''}${r.reverted ? `, ${r.reverted} undone` : ''}.</div>
          ${r.unknown.length ? html`<div class="small muted" style="margin-top:6px">Not on the site yet: ${r.unknown.join(', ')}. Their points are kept and count once those characters are added.</div>` : ''}`.s;
        busy(e.currentTarget, false); el.querySelector('#lt').value = '';
        await load(); draw();
      } catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    };
  }

  // ---------- rules ----------
  async function drawRules(t) {
    const c = JSON.parse(JSON.stringify(d.config));
    const bosses = await api('/bosses').catch(() => []);
    const field = (label, path, opts = {}) => {
      const v = path.split('.').reduce((o, k) => o?.[k], c);
      return html`<label class="field" style="${opts.w ? `width:${opts.w}` : ''}">${label}
        ${opts.select ? html`<select data-p="${path}">${opts.select.map(([val, l]) => html`<option value="${val}" ${String(v) === String(val) ? 'selected' : ''}>${l}</option>`)}</select>`
          : opts.check ? html`<span class="row" style="gap:6px"><input type="checkbox" data-p="${path}" ${v ? 'checked' : ''} /> <span class="small">${opts.check}</span></span>`
          : html`<input type="number" step="${opts.step || 1}" data-p="${path}" value="${v}" />`}
        ${opts.hint ? html`<span class="hint">${opts.hint}</span>` : ''}</label>`;
    };
    const roles = (path) => ({ select: Object.entries(ROLE_NAMES).map(([k, l]) => [k, l]) });
    render(t, html`<div class="stack" style="gap:16px;max-width:980px">
      <div class="card"><div class="card-h"><h3 class="grow">Access</h3></div><div class="card-b grid g-3" style="gap:12px">
        ${field('DKP', 'enabled', { check: 'Turn DKP on' })}
        ${field('Who manages points', 'manage_role', { ...roles(), hint: 'Give and take points, run decay, import from the addon, run raids and auctions in game.' })}
        ${field("Who sees everyone's points", 'view_role', { ...roles(), hint: 'Below this, members see only their own points, on the site and in the addon.' })}
        ${field('Alts', 'share_alts', { check: 'A player\'s characters share one balance' })}
        ${field('Starting points', 'start_balance', { hint: 'Given to a player the first time they earn any.' })}
      </div></div>
      <div class="card"><div class="card-h"><h3 class="grow">Earning points</h3></div><div class="card-b grid g-4" style="gap:12px">
        ${field('On time', 'awards.on_time', { step: 0.5 })}
        ${field('Counts from (minutes before start)', 'awards.on_time_early_min', { hint: 'Anyone in the raid from this early gets on-time points, even if they drop before the start.' })}
        ${field('Boss kill (default)', 'awards.boss_default', { step: 0.5 })}
        ${field('Raid end', 'awards.raid_end', { step: 0.5 })}
        ${field('Time in raid: points', 'awards.interval_points', { step: 0.5, hint: '0 = off' })}
        ${field('…every (minutes)', 'awards.interval_minutes')}
        ${field('Standby gets (%)', 'awards.standby_percent', { hint: 'Of each raid award, for players on standby.' })}
      </div>
      <div class="card-b" style="border-top:1px solid var(--line)"><div class="small" style="margin-bottom:8px"><b>Points per boss</b> <span class="dim">(blank = the default)</span></div>
        <div class="grid g-4" style="gap:8px">${bosses.map((b) => html`<label class="field small">${b.name}<input type="number" step="0.5" data-boss="${b.name}" value="${c.awards.boss[b.name] ?? ''}" placeholder="${c.awards.boss_default}" /></label>`)}</div></div></div>
      <div class="card"><div class="card-h"><h3 class="grow">Loot auctions</h3></div><div class="card-b grid g-4" style="gap:12px">
        ${field('Pricing', 'bidding.mode', { select: [['second_price', 'Second price (pays the 2nd bid + 1 step)'], ['open', 'Open (pays their bid)'], ['static', 'Static prices (by slot or item)']] })}
        ${field('Zero-sum', 'bidding.zero_sum', { check: 'Share spent points out to the raid' })}
        ${field('Minimum bid', 'bidding.min_bid', { step: 0.5 })}
        ${field('Bid step', 'bidding.increment', { step: 0.5, hint: 'Open bids must beat the leader by this.' })}
        ${field('Timer (seconds)', 'bidding.timer')}
        ${field('Anti-snipe (seconds)', 'bidding.anti_snipe', { hint: 'A late bid resets the timer to this. 0 = off.' })}
        ${field('Off-spec costs (%)', 'bidding.os_percent', { hint: 'Off-spec bids lose to any main-spec bid.' })}
        ${field('Can go negative by', 'bidding.max_negative', { hint: '0 = can\'t bid more than they have.' })}
        ${field('Ties', 'bidding.tie', { select: [['roll', 'Random roll'], ['balance', 'More points wins'], ['first', 'First bid wins']] })}
        ${field('Announce', 'bidding.show_bids', { check: 'Post the leading bid in raid chat (open)' })}
      </div></div>
      <div class="card"><div class="card-h"><h3 class="grow">Static prices by slot</h3><span class="small dim">for epics; set single items under Item prices</span></div><div class="card-b grid g-6" style="gap:8px">
        ${Object.keys(c.prices.slots).map((s) => field(s.replace('_', ' '), `prices.slots.${s}`, { step: 0.5 }))}
        ${field('Rares cost (%)', 'prices.rare_percent')}
      </div></div>
      <div class="card"><div class="card-h"><h3 class="grow">Decay and caps</h3></div><div class="card-b grid g-4" style="gap:12px">
        ${field('Decay (%)', 'decay.percent')}
        ${field('Runs', 'decay.schedule', { select: [['off', 'Only when run by hand'], ['weekly', 'Weekly'], ['monthly', 'Monthly']] })}
        ${field('Day', 'decay.day', { select: c.decay.schedule === 'monthly' ? Array.from({ length: 28 }, (_, i) => [i + 1, `Day ${i + 1}`]) : ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((n, i) => [i, n]) })}
        ${field('Hour (server time)', 'decay.hour')}
        ${field('Never below', 'decay.floor', { hint: 'Balances at or under this aren\'t decayed.' })}
        ${field('Negatives', 'decay.negatives', { check: 'Decay negative balances toward zero' })}
        ${field('Max balance', 'caps.max_balance', { hint: '0 = no cap' })}
        ${field('Max earned per week', 'caps.weekly_earn', { hint: '0 = no cap' })}
      </div></div>
      <div class="row"><button class="btn primary" id="save">${icon('check')}Save rules</button><span class="small dim">The addon gets new rules with the next import string from a raid's Addon tab.</span></div>
    </div>`);
    t.querySelector('[data-p="decay.schedule"]').onchange = (e) => { c.decay.schedule = e.target.value; };
    t.querySelector('#save').onclick = async (e) => {
      t.querySelectorAll('[data-p]').forEach((inp) => {
        const path = inp.dataset.p.split('.');
        const val = inp.type === 'checkbox' ? inp.checked : inp.tagName === 'SELECT' && Number.isNaN(Number(inp.value)) ? inp.value : inp.type === 'number' ? Number(inp.value) : inp.value;
        let o = c; path.slice(0, -1).forEach((k) => { o = o[k]; }); o[path.at(-1)] = inp.tagName === 'SELECT' && !Number.isNaN(Number(inp.value)) && path.at(-1) !== 'mode' ? Number(inp.value) : val;
      });
      c.awards.boss = {};
      t.querySelectorAll('[data-boss]').forEach((inp) => { if (inp.value !== '') c.awards.boss[inp.dataset.boss] = Number(inp.value); });
      busy(e.currentTarget);
      try { d.config = await api('/dkp/config', { method: 'PUT', body: c }); toast('Rules saved'); await load(); busy(e.currentTarget, false); }
      catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    };
  }

  // ---------- item prices ----------
  async function drawPrices(t) {
    const own = await api('/dkp/prices');
    render(t, html`<div class="grid g-2" style="align-items:start">
      <div class="card"><div class="card-h"><h3 class="grow">Find an item</h3></div><div class="card-b stack" style="gap:8px">
        <input id="iq" placeholder="Item name" /><div id="ir" class="stack" style="gap:6px"></div></div></div>
      <div class="card"><div class="card-h"><h3 class="grow">Custom prices</h3><span class="small dim">${own.length}</span></div>
        <div class="card-b stack" style="gap:6px">${own.length ? own.map((p) => html`<div class="row" style="gap:8px"><span class="grow q${p.quality ?? 4}">${p.name}</span>
          <span class="small">${p.price != null ? `price ${pts(p.price)}` : ''}${p.min_bid != null ? ` · min ${pts(p.min_bid)}` : ''}</span><button class="btn sm ghost" data-rm="${p.item_id}">Remove</button></div>`)
          : html`<div class="small dim">None. Items use the slot prices and the minimum bid from Rules.</div>`}</div></div></div>`);
    let timer;
    t.querySelector('#iq').oninput = (e) => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const items = await api(`/dkp/items?q=${encodeURIComponent(e.target.value)}`);
        const box = t.querySelector('#ir');
        box.innerHTML = items.map((i) => html`<div class="row" style="gap:6px"><span class="grow q${i.quality}">${i.name}</span>
          <input type="number" step="0.5" style="width:80px" placeholder="${pts(i.price)}" data-price="${i.id}" value="${i.custom ? i.price : ''}" title="Price" />
          <input type="number" step="0.5" style="width:80px" placeholder="min ${pts(d.config.bidding.min_bid)}" data-min="${i.id}" value="${i.min_bid ?? ''}" title="Minimum bid" />
          <button class="btn sm" data-set="${i.id}">Save</button></div>`.s).join('') || '<div class="small dim">No items.</div>';
        box.querySelectorAll('[data-set]').forEach((b) => b.onclick = async () => {
          const id = b.dataset.set;
          try { await api(`/dkp/prices/${id}`, { method: 'PUT', body: { price: box.querySelector(`[data-price="${id}"]`).value, min_bid: box.querySelector(`[data-min="${id}"]`).value } }); toast('Price saved'); drawPrices(t); }
          catch (err) { toast(err.message, 'err'); }
        });
      }, 250);
    };
    t.querySelectorAll('[data-rm]').forEach((b) => b.onclick = async () => { await api(`/dkp/prices/${b.dataset.rm}`, { method: 'PUT', body: { remove: true } }); drawPrices(t); });
  }

  draw();
}
