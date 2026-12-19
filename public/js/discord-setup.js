// "Set up channels for me": pick categories and channel names, the bot creates them with the right permissions
import { api, state, loadMeta } from './store.js';
import { html, modal, icon, toast, busy, esc } from './ui.js';

const slug = (n) => String(n || '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export async function openChannelSetup({ onDone } = {}) {
  let d = {};
  try { d = await api('/admin/discord'); } catch { /* roles are optional */ }
  const instances = state.meta.instances || [];
  let rows = instances.length
    ? instances.map((ins, i) => ({ name: slug(ins.short_name || ins.name), instance_id: ins.id, default: i === 0 }))
    : [{ name: 'raids', instance_id: '', default: true }];
  const rowHtml = (r, i) => html`<div class="row su-row" data-i="${i}" style="gap:8px;align-items:center">
      <span class="dim">#</span><input class="su-name" value="${r.name}" placeholder="channel name" style="flex:1;min-width:120px" maxlength="90" />
      <select class="su-ins" style="flex:1;min-width:140px"><option value="">Any raid</option>${instances.map((ins) => html`<option value="${ins.id}" ${String(r.instance_id) === String(ins.id) ? 'selected' : ''}>${ins.name} raids</option>`)}</select>
      <label class="small nowrap" title="Raids with no channel of their own post here"><input type="radio" name="su-def" class="su-def" ${r.default ? 'checked' : ''} /> Default</label>
      <button class="btn ghost icon sm su-del" title="Remove">${icon('trash')}</button></div>`;
  const body = html`<div class="stack" style="gap:16px">
      <div class="small muted">The bot creates these in <b>${(d.status?.guilds || [])[0]?.name || 'your server'}</b> with the right permissions, and the site starts using them. Existing categories and channels with the same names are reused and their permissions fixed; nothing else is touched.</div>
      <div class="card"><div class="card-h"><label class="row grow" style="gap:8px"><input type="checkbox" id="cs-craft" checked /><h3>Crafting</h3></label></div>
        <div class="card-b stack" style="gap:10px">
          <label class="field">Category<input id="cs-craft-cat" value="Crafting" maxlength="100" /></label>
          <div class="row" style="gap:10px;flex-wrap:wrap">
            <label class="field" style="flex:1;min-width:180px">Search channel<input id="cs-search" value="search" maxlength="90" /><span class="hint">/search here; the bot pins a how-to and clears other messages</span></label>
            <label class="field" style="flex:1;min-width:180px">Requests channel<input id="cs-req" value="requests" maxlength="90" /><span class="hint">read-only; private request threads open here</span></label>
          </div></div></div>
      <div class="card"><div class="card-h"><label class="row grow" style="gap:8px"><input type="checkbox" id="cs-sign" checked /><h3>Sign ups</h3></label></div>
        <div class="card-b stack" style="gap:10px">
          <label class="field">Category<input id="cs-sign-cat" value="Sign ups" maxlength="100" /></label>
          <div class="small muted">One channel per raid, or a single channel for all of them. Read-only: people sign up with the buttons on each post.</div>
          <div id="cs-rows" class="stack" style="gap:8px"></div>
          <div><button class="btn sm" id="cs-add">${icon('plus')}Add channel</button></div></div></div>
      <label class="field">Who can see them
        <select id="cs-role"><option value="">Everyone in the server</option>${(d.roles || []).map((r) => html`<option value="${r.id}">Only @${r.name}</option>`)}</select></label>
    </div>`;
  const { el, close } = modal({ title: 'Set up Discord channels', wide: true, body,
    footer: html`<button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="cs-go">${icon('bolt')}Create channels</button>` });
  const q = (s) => el.querySelector(s);
  const read = () => {
    rows = [...el.querySelectorAll('.su-row')].map((r) => ({ name: r.querySelector('.su-name').value, instance_id: r.querySelector('.su-ins').value, default: r.querySelector('.su-def').checked }));
  };
  const paint = () => {
    q('#cs-rows').innerHTML = rows.map(rowHtml).map((x) => x.s).join('') || '<div class="small dim">No channels.</div>';
    el.querySelectorAll('.su-del').forEach((b) => b.onclick = () => { read(); rows.splice(Number(b.closest('.su-row').dataset.i), 1); if (rows.length && !rows.some((r) => r.default)) rows[0].default = true; paint(); });
  };
  paint();
  q('#cs-add').onclick = () => { read(); rows.push({ name: '', instance_id: '', default: !rows.length }); paint(); el.querySelector('.su-row:last-child .su-name')?.focus(); };
  const toggle = (box, sel) => { q(box).onchange = () => q(sel).classList.toggle('dimmed', !q(box).checked); };
  toggle('#cs-craft', '#cs-craft-cat'); toggle('#cs-sign', '#cs-sign-cat');
  q('#cs-go').onclick = async (e) => {
    read();
    const body = {
      role_id: q('#cs-role').value || null,
      crafting: q('#cs-craft').checked ? { category: q('#cs-craft-cat').value, search: q('#cs-search').value, requests: q('#cs-req').value } : null,
      signups: q('#cs-sign').checked ? { category: q('#cs-sign-cat').value, channels: rows.filter((r) => r.name.trim()) } : null,
    };
    if (!body.crafting && !body.signups?.channels.length) return toast('Tick Crafting or add a sign-up channel', 'err');
    const btn = e.currentTarget; busy(btn);
    try {
      const r = await api('/admin/discord/setup-server', { method: 'POST', body });
      toast([r.created.length ? `Created ${r.created.join(', ')}` : '', r.updated.length ? `Fixed ${r.updated.join(', ')}` : ''].filter(Boolean).join('. ') || 'All set');
      close(); await loadMeta(); onDone?.();
    } catch (err) { toast(err.message, 'err'); busy(btn, false); }
  };
}
