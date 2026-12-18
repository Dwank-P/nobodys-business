// The bell in the top bar: crafting requests waiting on you, with the same buttons as the Discord thread
import { api } from './store.js';
import { html, icon, relTime, toast, busy, esc } from './ui.js';

let timer = null;
export function mountBell(slot) {
  if (!slot) return;
  let data = { count: 0, items: [] };
  let open = false;
  const paint = () => {
    slot.innerHTML = html`<button class="btn ghost icon bell ${data.count ? 'has' : ''}" id="bell" title="Notifications">${icon('bell')}${data.count ? html`<span class="bell-n">${data.count > 99 ? '99+' : data.count}</span>` : ''}</button>
      ${open ? html`<div class="bell-pop">
        <div class="bell-h"><b>Needs you</b><a href="/crafting?tab=requests" data-link class="small">All requests</a></div>
        ${data.items.length ? data.items.map((r) => html`<div class="bell-item">
          <div class="grow"><div><b>${r.recipe}</b></div>
            <div class="small dim">${r.mine_as === 'crafter' ? html`${r.requester} asked ${r.crafter} to craft it` : html`${r.crafter} crafted it: did you get it?`} · ${relTime(r.created_at)}</div>
            ${r.note ? html`<div class="small muted" style="margin-top:2px">“${r.note}”</div>` : ''}</div>
          <div class="row" style="gap:6px">${r.mine_as === 'crafter'
            ? html`<button class="btn sm primary" data-act="crafted" data-id="${r.id}">Crafted</button><button class="btn sm ghost" data-act="decline" data-id="${r.id}">Decline</button>`
            : html`<button class="btn sm primary" data-act="received" data-id="${r.id}">Received</button>`}</div></div>`)
          : html`<div class="small muted" style="padding:14px">You're all caught up.</div>`}
      </div>` : ''}`.s;
    slot.querySelector('#bell').onclick = (e) => { e.stopPropagation(); open = !open; if (open) refresh(); else paint(); };
    slot.querySelectorAll('[data-act]').forEach((b) => b.onclick = async (e) => {
      e.stopPropagation(); busy(b);
      try { await api(`/tradeskills/requests/${b.dataset.id}/${b.dataset.act}`, { method: 'POST', body: {} }); await refresh(); window.dispatchEvent(new Event('rf-requests-changed')); }
      catch (err) { toast(err.message, 'err'); busy(b, false); }
    });
  };
  const refresh = async () => { try { data = await api('/notifications'); } catch { /* signed out or offline */ } paint(); };
  // close on a click outside, or on a link inside (the router still sees the click)
  document.addEventListener('click', (e) => { if (open && (!e.target.closest('.bell-pop') || e.target.closest('a'))) { open = false; setTimeout(paint); } });
  window.addEventListener('rf-requests-changed', refresh);
  clearInterval(timer); timer = setInterval(() => { if (!document.hidden) refresh(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  refresh();
}
