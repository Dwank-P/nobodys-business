// Shared UI helpers: escaping, icons, modals, toasts, formatting.

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Tagged template that escapes interpolations unless wrapped with raw()
const RAW = Symbol('raw');
export const raw = (s) => ({ [RAW]: true, s: String(s ?? '') });
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < vals.length) out += fmtVal(vals[i]);
  });
  return raw(out);
}
function fmtVal(v) {
  if (v == null || v === false) return '';
  if (Array.isArray(v)) return v.map(fmtVal).join('');
  if (typeof v === 'object' && v[RAW]) return v.s;
  return esc(v);
}
export const render = (el, tpl) => { el.innerHTML = typeof tpl === 'string' ? tpl : tpl.s; };

// ---------- Icons (inline SVG, stroke-based) ----------
const P = {
  home: '<path d="M3 11 12 3l9 8"/><path d="M5 10v10h14V10"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c2 .7 3.2 2.5 3.6 5.2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4.4 4.2-6.5 8-6.5s7 2.1 8 6.5"/>',
  sword: '<path d="M14.5 17.5 3 6V3h3l11.5 11.5"/><path d="m13 19 6-6M16 16l4 4M19 21l2-2"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.4 8.4 8 9 4.6-.6 8-4 8-9V6z"/>',
  cross: '<path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z"/>',
  bow: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".8" fill="currentColor"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  shirt: '<path d="M9 4c.6 1.4 1.7 2 3 2s2.4-.6 3-2l5 2.2-1.8 4.3-2.2-.9V20H8V9.6l-2.2.9L4 6.2z" fill="currentColor"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5v.5"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.6 4.5L20 16"/><path d="M20 20v-4h-4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  wand: '<path d="m4 20 11-11M14 4v3M19 9h-3M17.5 5.5 16 7M20 14l-2-.5M10 4l.5 2"/>',
  star: '<path d="m12 3 2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-2.9-5.4 2.9 1.1-6L3.2 9.4l6.1-.8z"/>',
  logout: '<path d="M15 4h4v16h-4M10 17l-5-5 5-5M5 12h11"/>',
  discord: '<path d="M8 5.5c-1.6.3-3 .8-4.2 1.6C2.2 10 1.6 13 1.8 16c1.4 1.1 3 1.8 4.6 2.2l1-1.7M16 5.5c1.6.3 3 .8 4.2 1.6 1.6 2.9 2.2 5.9 2 8.9-1.4 1.1-3 1.8-4.6 2.2l-1-1.7M7 16.5c3.3 1.3 6.7 1.3 10 0"/><circle cx="9" cy="12" r="1.4"/><circle cx="15" cy="12" r="1.4"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  unlock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  map: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14M15 6v14"/>',
  crown: '<path d="m3 8 4.5 4L12 5l4.5 7L21 8l-2 11H5z"/>',
  bench: '<path d="M3 10h18M5 10v8M19 10v8M3 14h18"/>',
  flask: '<path d="M9 3h6M10 3v6L4.5 18.5A2 2 0 0 0 6.2 21.5h11.6a2 2 0 0 0 1.7-3L14 9V3"/><path d="M7 15h10"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  upload: '<path d="M12 20V9M7 14l5-5 5 5M5 4h14"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15L6 16z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  hand: '<path d="M8 11V5.5a1.5 1.5 0 0 1 3 0V11M11 10V4a1.5 1.5 0 0 1 3 0v6M14 10V5.5a1.5 1.5 0 0 1 3 0V13c0 4-2.5 7-6.5 7S5 17.5 4.2 15l-1-3.2a1.4 1.4 0 0 1 2.5-1.2L8 13"/>',
  pen: '<path d="M4 20l4-1L19.5 7.5a2.1 2.1 0 0 0-3-3L5 16z"/><path d="m14.5 6.5 3 3"/>',
  arrow: '<path d="M5 19 19 5M10 5h9v9"/>',
  eraser: '<path d="m16 3 5 5-11 11H5l-2-2z"/><path d="m9 10 5 5M10 19h10"/>',
  eraserAll: '<path d="M4 20h16"/><path d="M6 16 16 6M8 6l8 8"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  door: '<path d="M14 3H6v18h8"/><path d="M14 3l5 2v14l-5 2z"/><circle cx="12" cy="12" r=".8" fill="currentColor"/>',
};
export const icon = (name, cls = '') => raw(`<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`);

export const ROLE_META = {
  tank: { label: 'Tank', icon: 'shield', plural: 'Tanks' },
  healer: { label: 'Healer', icon: 'cross', plural: 'Healers' },
  melee: { label: 'Melee', icon: 'sword', plural: 'Melee' },
  ranged: { label: 'Ranged', icon: 'bow', plural: 'Ranged' },
};
export const roleIcon = (role) => icon(ROLE_META[role]?.icon || 'user', `role-ic role-${role}`);

export const STATUS_META = {
  signed: { label: 'Signed up', badge: 'green' },
  tentative: { label: 'Tentative', badge: 'amber' },
  late: { label: 'Late', badge: 'blue' },
  absent: { label: 'Absent', badge: 'red' },
};
export const USER_ROLES = {
  owner: { label: 'Site Owner', badge: 'gold', icon: 'crown' },
  admin: { label: 'Admin', badge: 'red', icon: 'shield' },
  raid_leader: { label: 'Raid Leader', badge: 'blue', icon: 'sword' },
  member: { label: 'Member', badge: '', icon: 'user' },
  pug: { label: 'Pug', badge: 'purple', icon: 'user' },
  pending: { label: 'Pending', badge: 'amber', icon: 'clock' },
};

export function instanceBanner(short = '', name = '') {
  const s = `${short} ${name}`.toLowerCase();
  if (s.includes('ony')) return 'b-ony';
  if (s.includes('barrow')) return 'b-barrow';
  if (s.includes('hyjal')) return 'b-hyjal';
  if (s.includes('mc') || s.includes('molten')) return 'b-mc';
  if (s.includes('bwl') || s.includes('blackwing')) return 'b-bwl';
  if (s.includes('zg') || s.includes('zul')) return 'b-zg';
  if (s.includes('aq') || s.includes('qiraj')) return 'b-aq';
  if (s.includes('naxx')) return 'b-naxx';
  return 'b-default';
}

// ---------- Formatting ----------
export const fmtDate = (iso, opts = {}) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', ...opts });
export const fmtTime = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
export function relTime(iso) {
  const t = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z').getTime();
  const d = (t - Date.now()) / 1000;
  const a = Math.abs(d);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (a < 60) return rtf.format(Math.round(d), 'second');
  if (a < 3600) return rtf.format(Math.round(d / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(d / 3600), 'hour');
  if (a < 86400 * 30) return rtf.format(Math.round(d / 86400), 'day');
  return new Date(t).toLocaleDateString();
}
export const toLocalInput = (iso) => {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const initials = (s = '?') => s.split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();

// ---------- Toasts ----------
export function toast(msg, type = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `${icon(type === 'err' ? 'alert' : 'check', 't-ic').s}<div>${esc(msg)}</div>`;
  document.getElementById('toasts').appendChild(el);
  setTimeout(() => { el.style.transition = '.3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, type === 'err' ? 5000 : 2800);
}

// ---------- Modals ----------
export function modal({ title, body, footer, wide = false, onMount }) {
  const root = document.getElementById('modal-root');
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
    <div class="mh"><h2>${esc(title)}</h2><button class="btn ghost icon" data-close>${icon('x').s}</button></div>
    <div class="mb">${body?.s ?? body ?? ''}</div>
    ${footer ? `<div class="mf">${footer.s ?? footer}</div>` : ''}
  </div>`;
  const close = () => { bg.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(); });
  bg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  document.addEventListener('keydown', onKey);
  root.appendChild(bg);
  const m = bg.querySelector('.modal');
  onMount?.(m, close);
  setTimeout(() => m.querySelector('input:not([type=hidden]),select,textarea')?.focus(), 30);
  return { el: m, close };
}

export function confirmDialog(title, message, { danger = true, ok = 'Confirm' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const { el, close } = modal({
      title,
      body: html`<p class="muted" style="margin:0">${message}</p>`,
      footer: html`<button class="btn ghost" data-close>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${ok}</button>`,
    });
    el.querySelector('[data-ok]').addEventListener('click', () => { done = true; close(); resolve(true); });
    const obs = new MutationObserver(() => { if (!el.isConnected) { obs.disconnect(); if (!done) resolve(false); } });
    obs.observe(document.getElementById('modal-root'), { childList: true });
  });
}

export function formData(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else o[el.name] = el.value;
  }
  return o;
}

export function busy(btn, on = true) {
  if (!btn) return;
  btn.disabled = on;
  if (on) { btn.dataset.label = btn.innerHTML; btn.innerHTML = '<span class="spinner" style="width:16px;height:16px;border-width:2px"></span>'; }
  else if (btn.dataset.label) btn.innerHTML = btn.dataset.label;
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied to clipboard'); }
  catch { toast('Copy failed: select and copy manually', 'err'); }
}

// A user's picture, or their initials when they haven't uploaded one
export const userAvatar = (u, cls = 'avatar') => (u?.avatar_url
  ? raw(`<span class="${cls} has-img" data-i="${esc(initials(u.display_name || '?'))}"><img src="${esc(u.avatar_url)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="const s=this.parentNode;s.classList.remove('has-img');s.textContent=s.dataset.i" /></span>`)
  : raw(`<span class="${cls}">${esc(initials(u?.display_name || '?'))}</span>`));

// Shrinks a picture in the browser to a square of `box` pixels (cropped to fill), as WebP (PNG if WebP can't be made)
export async function shrinkSquare(file, box = 128) {
  const img = await new Promise((ok, bad) => {
    const url = URL.createObjectURL(file); const im = new Image();
    im.onload = () => ok(im); im.onerror = () => bad(new Error('That file is not a picture the browser can open'));
    im.src = url;
  });
  const w = img.naturalWidth; const h = img.naturalHeight; const side = Math.min(w, h);
  const c = document.createElement('canvas'); c.width = box; c.height = box;
  const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, box, box);
  URL.revokeObjectURL(img.src);
  const toUrl = (type, q) => new Promise((ok) => c.toBlob((b) => {
    if (!b) return ok(null);
    const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(b);
  }, type, q));
  let out = await toUrl('image/webp', 0.88);
  if (!out || !out.startsWith('data:image/webp')) out = await toUrl('image/png');
  return out;
}

// an item name that opens its Wowhead page and shows Wowhead's tooltip on hover (the same as boss pages and raid night;
// tooltips.js is loaded in index.html)
export const WOWHEAD_ITEM = (id) => `https://www.wowhead.com/forever/item=${id}`;
export function itemLink(id, name, quality = 4, cls = '') {
  return html`<a class="item-name q${quality ?? 4} ${cls}" href="${WOWHEAD_ITEM(id)}" target="_blank" rel="noopener">${name || `Item ${id}`}</a>`;
}
// Wowhead only adds tooltips to links that exist when it scans, so scan again whenever the page or a dialog changes
(() => {
  if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
  let t;
  const again = () => { clearTimeout(t); t = setTimeout(() => { try { window.$WowheadPower?.refreshLinks(); } catch { /* tooltips are optional */ } }, 150); };
  const watch = () => ['root', 'modal-root'].forEach((id) => { const el = document.getElementById(id); if (el) new MutationObserver(again).observe(el, { childList: true, subtree: true }); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch); else watch();
})();
