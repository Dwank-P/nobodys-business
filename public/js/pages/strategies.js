import { state, api, can } from '../store.js';
import { html, render, icon, toast, modal, confirmDialog, busy, relTime } from '../ui.js';
import { navigate } from '../app.js';
import { clientKey } from './board.js';

export function liveCards(list) {
  return html`<div class="live-list">${list.map((b) => html`
    <a class="card live-card" href="/live/${b.id}" data-link>
      <img src="${b.backdrop_url}" alt="" loading="lazy" />
      <div style="min-width:0;flex:1"><div class="row" style="gap:6px"><span class="live-pill"><span class="dot"></span>LIVE</span><span class="small dim">${b.viewers} watching</span></div>
        <div class="ellipsis" style="font-weight:700;margin-top:4px">${b.title}</div>
        <div class="small muted ellipsis">${b.boss_name ? `${b.boss_name} · ` : ''}${b.instance_name || 'Strategy'} · ${b.owner_name}</div></div>
    </a>`)}</div>`;
}

export async function startBoard(body) {
  const b = await api('/live', { method: 'POST', body: { ...body, key: clientKey() } });
  navigate(`/live/${b.id}`);
}

export async function newBoardModal(preset = {}) {
  const inst = state.meta.instances;
  const bosses = await api('/bosses').catch(() => []);
  const bossOpts = (iid) => html`<option value="">Whole raid / no specific boss</option>${bosses.filter((b) => b.instance_id === Number(iid)).map((b) => html`<option value="${b.id}" ${preset.boss_id === b.id ? 'selected' : ''}>${b.name}${b.backdrop ? '' : ' (no map yet)'}</option>`)}`;
  const { el, close } = modal({
    title: 'Start a live strategy board',
    body: html`<div class="form-grid">
      <label class="field">Raid<select id="ninst"><option value="">Any / other</option>${inst.map((i) => html`<option value="${i.id}" ${preset.instance_id === i.id ? 'selected' : ''}>${i.name} (${i.size})</option>`)}</select></label>
      <label class="field">Boss<select id="nboss">${bossOpts(preset.instance_id)}</select></label>
      <label class="field full">Title<input id="ntitle" placeholder="Defaults to the boss name, e.g. Onyxia plan" maxlength="80" /></label>
      <div class="full small muted">Anyone with the link, even if not signed in, can watch. They can ask to draw and you approve them. It shows on the home page while it's open.</div></div>`,
    footer: html`<button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="go">${icon('map')}Open board</button>`,
  });
  el.querySelector('#ninst').onchange = (e) => { el.querySelector('#nboss').innerHTML = bossOpts(e.target.value).s; };
  el.querySelector('#go').onclick = async (e) => {
    busy(e.currentTarget);
    try { close(); await startBoard({ instance_id: el.querySelector('#ninst').value || null, boss_id: el.querySelector('#nboss').value || null, title: el.querySelector('#ntitle').value }); }
    catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
  };
}

export async function strategiesPage(view) {
  const instFilter = Number(new URLSearchParams(location.search).get('instance')) || null;
  const [live, strats] = await Promise.all([api('/live'), api('/strategies')]);
  const groups = new Map();
  for (const s of strats) {
    if (instFilter && s.instance_id !== instFilter) continue;
    const k = s.instance_name ? `${s.instance_name}${s.boss_name ? ` · ${s.boss_name}` : ''}` : 'Other';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  const mayEdit = (s) => s.created_by === state.me.id || can('raid_leader');
  render(view, html`
    <div class="page-head">
      <div><h1>Strategy boards</h1><div class="sub">Plan boss fights on the map with tokens and drawings, live with the raid.</div></div>
      <div class="actions">${can('raid_leader') ? html`<a class="btn" href="/strategies/bosses" data-link>${icon('crown')}Manage bosses & maps</a>` : ''}${can('member') ? html`<button class="btn primary" id="newb">${icon('plus')}New live board</button>` : ''}</div>
    </div>
    <div class="row" style="margin-bottom:12px"><h2>Live now</h2><span class="small dim">${live.length} open</span></div>
    ${live.length ? liveCards(live) : html`<div class="card card-b muted small">No boards are open right now.</div>`}

    <div class="row mt" style="margin-bottom:12px"><h2>Saved strategies</h2>
      ${instFilter ? html`<a class="small right" href="/strategies" data-link>Show all raids</a>` : ''}</div>
    ${groups.size ? [...groups.entries()].map(([g, list]) => html`
      <h3 class="muted" style="font-family:var(--font);font-size:12px;letter-spacing:.12em;text-transform:uppercase;margin:16px 0 10px">${g}</h3>
      <div class="bd-grid">${list.map((s) => html`<div class="card" style="padding:8px">
        <img src="${s.backdrop_url}" alt="" style="width:100%;aspect-ratio:16/10;object-fit:cover;border-radius:8px" loading="lazy" />
        <div style="padding:8px 4px 4px"><b>${s.name}</b><div class="small dim">${s.token_count} tokens · ${s.stroke_count} drawings · ${s.author || ''} · ${relTime(s.updated_at)}</div></div>
        <div class="row" style="padding:4px"><button class="btn sm primary" data-open="${s.id}">${icon('map')}Open live</button>
          ${mayEdit(s) ? html`<button class="btn sm ghost icon right" data-del="${s.id}" title="Delete">${icon('trash')}</button>` : ''}</div>
      </div>`)}</div>`)
      : html`<div class="card empty">${icon('map')}<h3>No saved strategies yet</h3><p class="muted">Open a board, place the raid, then press Save.</p></div>`}`);

  view.querySelector('#newb')?.addEventListener('click', () => newBoardModal({ instance_id: instFilter }));
  view.querySelectorAll('[data-open]').forEach((b) => b.onclick = async () => {
    busy(b);
    try { await startBoard({ strategy_id: Number(b.dataset.open) }); } catch (e) { toast(e.message, 'err'); busy(b, false); }
  });
  view.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
    if (!(await confirmDialog('Delete strategy?', 'This saved strategy is removed for everyone.', { ok: 'Delete' }))) return;
    await api(`/strategies/${b.dataset.del}`, { method: 'DELETE' });
    toast('Deleted'); strategiesPage(view);
  });
  // keep the live list fresh
  const t = setInterval(async () => {
    if (document.querySelector('.modal-bg')) return;
    const l = await api('/live').catch(() => null);
    if (l && JSON.stringify(l.map((x) => [x.id, x.viewers])) !== JSON.stringify(live.map((x) => [x.id, x.viewers]))) strategiesPage(view);
  }, 10000);
  return () => clearInterval(t);
}
