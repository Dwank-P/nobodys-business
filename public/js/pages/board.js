// Live strategy board: shared map with tokens and drawings, synced over Server-Sent Events.
import { state, api, can } from '../store.js';
import { html, raw, render, icon, esc, toast, modal, confirmDialog, busy, copyText } from '../ui.js';
import { TOKEN_DEFS, tokenSvg } from '../tokens.js';
import { navigate } from '../app.js';

const COLORS = ['#ff4d4d', '#ff9f1a', '#ffe14d', '#4dff88', '#4dd2ff', '#c77dff', '#ffffff'];
const WIDTHS = [[3, 'Thin'], [6, 'Medium'], [12, 'Thick']];

export function clientKey() {
  let k = sessionStorage.getItem('rf-ck');
  if (!k) { k = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join(''); sessionStorage.setItem('rf-ck', k); }
  return k;
}
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export async function boardPage(view, id) {
  const key = clientKey();
  const st = {
    info: null, you: 'viewer', tokens: new Map(), strokes: [], backdropUrl: '/img/maps/arena.svg',
    tool: 'move', color: COLORS[0], width: 6, dragging: null, drawing: null, ended: false,
  };
  let es = null;
  let queue = [];
  let flushTimer = null;
  let guestName = localStorage.getItem('rf-guest-name') || '';

  const canEdit = () => st.you === 'owner' || st.you === 'editor';

  // ---------------- Network ----------------
  function connect() {
    const qs = new URLSearchParams({ k: key, n: state.me?.display_name || guestName || 'Guest' });
    es = new EventSource(`/api/live/${id}/stream?${qs}`);
    es.addEventListener('state', (e) => {
      const d = JSON.parse(e.data);
      st.info = d; st.you = d.you;
      st.tokens = new Map(d.state.tokens.map((t) => [t.id, t]));
      st.strokes = d.state.strokes;
      st.backdropUrl = d.backdrop_url;
      drawAll();
    });
    es.addEventListener('meta', (e) => {
      const d = JSON.parse(e.data);
      const prev = st.you;
      st.info = { ...st.info, ...d }; st.you = d.you;
      if (prev !== st.you) {
        if (st.you === 'editor') toast('You can draw on this board now');
        if (prev === 'editor' && st.you === 'viewer') toast('Drawing access was removed', 'err');
        if (prev === 'requested' && st.you === 'viewer') toast('Your request to draw was declined', 'err');
        drawAll();
      } else drawPanel();
      drawHeader();
    });
    es.addEventListener('ops', (e) => {
      const d = JSON.parse(e.data);
      for (const op of d.ops) applyOp(op);
      renderTokens(); redraw();
      drawHeader();
    });
    es.addEventListener('end', (e) => {
      st.ended = true;
      es.close();
      const d = JSON.parse(e.data);
      render(view, html`<div class="card empty">${icon('map')}<h3>This board has ended</h3><p class="muted">${d.reason}</p>
        <a class="btn" href="${state.me ? '/strategies' : '/'}" data-link>Back</a></div>`);
    });
    es.onerror = () => { if (st.ended) es.close(); };
  }

  function applyOp(op) {
    switch (op.t) {
      case 'token.upsert':
        if (st.dragging && st.dragging.id === op.token.id) return; // don't fight a local drag
        st.tokens.set(op.token.id, op.token); break;
      case 'token.remove': st.tokens.delete(op.id); break;
      case 'stroke.add': st.strokes = st.strokes.filter((s) => s.id !== op.stroke.id).concat(op.stroke); break;
      case 'stroke.remove': st.strokes = st.strokes.filter((s) => s.id !== op.id); break;
      case 'reset': st.tokens = new Map(op.state.tokens.map((t) => [t.id, t])); st.strokes = op.state.strokes; break;
      case 'background': st.backdropUrl = op.url || st.backdropUrl; { const img = view.querySelector('#bg'); if (img) img.src = st.backdropUrl; } break;
      default:
    }
  }

  // Ops are applied locally right away and sent in small batches (token moves are coalesced)
  function send(op, { local = true } = {}) {
    if (!canEdit()) return;
    if (local) { applyOp(op); }
    if (op.t === 'token.upsert' && !op.final) queue = queue.filter((q) => !(q.t === 'token.upsert' && !q.final && q.token.id === op.token.id));
    queue.push(op);
    if (!flushTimer) flushTimer = setTimeout(flush, op.t === 'token.upsert' && !op.final ? 60 : 0);
  }
  async function flush() {
    flushTimer = null;
    if (!queue.length) return;
    const ops = queue; queue = [];
    try { await api(`/live/${id}/ops`, { method: 'POST', body: { key, ops } }); }
    catch (e) { toast(e.message, 'err'); }
  }

  // ---------------- Layout ----------------
  function shellHtml() {
    return html`
      <div class="board-page">
        <div class="board-head" id="bhead"></div>
        <div class="board-wrap">
          <div class="board-tools" id="tools"></div>
          <div class="board-stage">
            <div class="board" id="board">
              <img id="bg" alt="" draggable="false" />
              <canvas id="cv"></canvas>
              <div class="tokens" id="tokens"></div>
            </div>
          </div>
          <aside class="board-side" id="side"></aside>
        </div>
      </div>`;
  }

  function drawAll() {
    if (!view.querySelector('#board')) { render(view, shellHtml()); bindBoard(); }
    view.querySelector('#bg').src = st.backdropUrl;
    view.querySelector('.board-page').classList.toggle('readonly', !canEdit());
    drawHeader(); drawTools(); drawPanel(); renderTokens(); resize();
  }

  function drawHeader() {
    const i = st.info;
    if (!i) return;
    const h = view.querySelector('#bhead');
    if (!h) return;
    render(h, html`
      <div style="min-width:0">
        <div class="row" style="gap:8px"><span class="live-pill"><span class="dot"></span>LIVE</span>
          <span class="small muted">${i.boss_name ? `${i.boss_name} · ` : ''}${i.instance_name || 'Strategy'} · hosted by ${i.owner_name}</span></div>
        <h1 class="ellipsis" style="margin-top:4px" ${st.you === 'owner' ? 'contenteditable="plaintext-only" spellcheck="false"' : ''} id="btitle">${i.title}</h1>
      </div>
      <div class="row wrap right" style="gap:8px">
        <span class="badge">${icon('users', 'role-ic')}${i.viewers} watching</span>
        <button class="btn sm" id="share">${icon('link')}Copy link</button>
        ${st.you === 'owner' ? html`<button class="btn sm danger" id="end">${icon('x')}End board</button>` : ''}
      </div>`);
    const t = h.querySelector('#btitle');
    if (st.you === 'owner') {
      t.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); t.blur(); } });
      t.addEventListener('blur', () => { const v = t.textContent.trim(); if (v && v !== i.title) api(`/live/${id}`, { method: 'PATCH', body: { title: v } }).catch((e) => toast(e.message, 'err')); });
    }
    h.querySelector('#share').onclick = () => copyText(`${location.origin}/live/${id}`);
    h.querySelector('#end')?.addEventListener('click', async () => {
      if (!(await confirmDialog('End this board?', 'Everyone watching will be disconnected. Save it first if you want to keep it.', { ok: 'End board' }))) return;
      await api(`/live/${id}`, { method: 'DELETE' }).catch(() => {});
      navigate('/strategies');
    });
  }

  function drawTools() {
    const t = view.querySelector('#tools');
    if (!canEdit()) { t.innerHTML = ''; return; }
    const tool = (k, ic, label, key) => html`<button class="tool ${st.tool === k ? 'on' : ''}" data-tool="${k}" title="${label} (${key})">${icon(ic)}</button>`;
    render(t, html`
      ${tool('move', 'hand', 'Move tokens', 'V')}
      ${tool('pen', 'pen', 'Pen', 'P')}
      ${tool('arrow', 'arrow', 'Arrow', 'A')}
      ${tool('eraser', 'eraser', 'Eraser', 'E')}
      <div class="tool-sep"></div>
      ${COLORS.map((c) => html`<button class="swatch ${st.color === c ? 'on' : ''}" data-color="${c}" style="--sw:${c}" title="Colour"></button>`)}
      <div class="tool-sep"></div>
      ${WIDTHS.map(([w, l]) => html`<button class="tool ${st.width === w ? 'on' : ''}" data-width="${w}" title="${l} line"><span class="wdot" style="width:${4 + w}px;height:${4 + w}px"></span></button>`)}
      <div class="tool-sep"></div>
      <button class="tool" id="undo" title="Undo (Ctrl+Z)">${icon('undo')}</button>
      <button class="tool" id="clearpen" title="Clear drawings">${icon('eraserAll')}</button>
      <button class="tool danger" id="clearall" title="Clear everything">${icon('trash')}</button>`);
    t.querySelectorAll('[data-tool]').forEach((b) => b.onclick = () => setTool(b.dataset.tool));
    t.querySelectorAll('[data-color]').forEach((b) => b.onclick = () => { st.color = b.dataset.color; if (st.tool === 'move' || st.tool === 'eraser') st.tool = 'pen'; drawTools(); updateCursor(); });
    t.querySelectorAll('[data-width]').forEach((b) => b.onclick = () => { st.width = Number(b.dataset.width); drawTools(); });
    t.querySelector('#undo').onclick = () => send({ t: 'undo' }, { local: false });
    t.querySelector('#clearpen').onclick = () => send({ t: 'clear', what: 'strokes' }, { local: false });
    t.querySelector('#clearall').onclick = async () => {
      if (await confirmDialog('Clear the whole board?', 'All tokens and drawings are removed. You can undo this.', { ok: 'Clear board' })) send({ t: 'clear', what: 'all' }, { local: false });
    };
  }
  function setTool(k) { st.tool = k; drawTools(); updateCursor(); }
  function updateCursor() {
    const b = view.querySelector('#board');
    if (!b) return;
    b.dataset.tool = canEdit() ? st.tool : 'view';
  }

  function drawPanel() {
    const side = view.querySelector('#side');
    if (!side || !st.info) return;
    const i = st.info;
    const groups = {};
    for (const [k, d] of Object.entries(TOKEN_DEFS)) (groups[d.group] ||= []).push([k, d]);
    const loggedIn = !!state.me;
    render(side, html`
      ${canEdit() ? html`<div class="card">
        <div class="card-h"><h3 class="grow">Tokens</h3><span class="small dim">Drag onto the map</span></div>
        <div class="card-b stack" style="gap:10px">${Object.entries(groups).map(([g, list]) => html`
          <div><div class="pool-section" style="padding:0 0 6px">${g}</div>
          <div class="palette">${list.map(([k, d]) => html`<div class="pal" draggable="true" data-type="${k}" title="${d.label}">${raw(tokenSvg(k))}<span>${d.label}</span></div>`)}</div></div>`)}
          <div class="small dim">Double-click a token to label it (e.g. a player name). Drag it off the map or press Delete to remove it.</div>
        </div></div>` : ''}

      <div class="card">
        <div class="card-h"><h3 class="grow">People</h3><span class="badge">${i.viewers} online</span></div>
        <div class="card-b stack" style="gap:8px">
          <div class="row small">${icon('crown', 'role-ic')}<b>${i.owner_name}</b><span class="dim">owner${i.owner_online ? '' : ' (away)'}</span></div>
          ${i.editors.map((e) => html`<div class="row small">${icon('pen', 'role-ic')}${e.name}<span class="dim">can draw</span>${st.you === 'owner' ? html`<button class="btn sm ghost right" data-revoke="${e.id}">Remove</button>` : ''}</div>`)}
          ${st.you === 'owner' && i.requests.length ? html`<div class="pool-section" style="padding:6px 0 0">Requests to draw</div>
            ${i.requests.map((r) => html`<div class="row small request">${icon('hand', 'role-ic')}<span class="grow">${r.name}</span>
              <button class="btn sm primary" data-approve="${r.id}">Allow</button><button class="btn sm ghost" data-deny="${r.id}">Deny</button></div>`)}` : ''}
          ${st.you === 'viewer' ? html`<div class="stack" style="gap:8px;margin-top:6px">
              ${loggedIn ? '' : html`<input id="gname" placeholder="Your name" maxlength="24" value="${guestName}" />`}
              <button class="btn primary" id="reqdraw">${icon('pen')}Ask to draw</button></div>` : ''}
          ${st.you === 'requested' ? html`<div class="small muted" style="margin-top:6px">${icon('clock', 'role-ic')} Waiting for ${i.owner_name} to approve…</div>` : ''}
          ${!loggedIn ? html`<div class="small dim" style="margin-top:4px">Watching as a guest. <a href="/login" data-link>Sign in</a> to save strategies.</div>` : ''}
        </div></div>

      ${canEdit() && loggedIn ? html`<div class="card">
        <div class="card-h"><h3 class="grow">Map & strategy</h3></div>
        <div class="card-b stack" style="gap:8px">
          ${st.you === 'owner' ? html`<label class="field">Boss<select id="bosspick"><option value="">No specific boss</option>
            ${(st.bossList || []).filter((b) => !i.instance_id || b.instance_id === i.instance_id).map((b) => html`<option value="${b.id}" ${i.boss_id === b.id ? 'selected' : ''}>${b.name}</option>`)}</select></label>` : ''}
          <button class="btn" id="bgpick">${icon('map')}Change map image</button>
          <button class="btn" id="load">${icon('download')}Load a saved strategy</button>
          ${i.strategy_id ? html`<button class="btn primary" id="save">${icon('check')}Save</button><button class="btn" id="saveas">Save as new…</button>`
            : html`<button class="btn primary" id="saveas">${icon('check')}Save strategy…</button>`}
        </div></div>` : ''}
    `);
    side.querySelectorAll('.pal').forEach((p) => {
      p.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/token', p.dataset.type); e.dataTransfer.effectAllowed = 'copy'; });
      p.addEventListener('click', () => addToken(p.dataset.type, 0.5 + (Math.random() - 0.5) * 0.1, 0.5 + (Math.random() - 0.5) * 0.1));
    });
    side.querySelector('#reqdraw')?.addEventListener('click', async (e) => {
      const n = side.querySelector('#gname');
      if (n) { guestName = n.value.trim(); if (!guestName) { toast('Enter your name first', 'err'); n.focus(); return; } localStorage.setItem('rf-guest-name', guestName); }
      busy(e.currentTarget);
      try { await api(`/live/${id}/request`, { method: 'POST', body: { key, name: guestName } }); toast(`Asked ${i.owner_name} for permission`); }
      catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    });
    side.querySelectorAll('[data-approve]').forEach((b) => b.onclick = () => api(`/live/${id}/approve`, { method: 'POST', body: { id: b.dataset.approve } }).catch((e) => toast(e.message, 'err')));
    side.querySelectorAll('[data-deny]').forEach((b) => b.onclick = () => api(`/live/${id}/deny`, { method: 'POST', body: { id: b.dataset.deny } }).catch((e) => toast(e.message, 'err')));
    side.querySelectorAll('[data-revoke]').forEach((b) => b.onclick = () => api(`/live/${id}/deny`, { method: 'POST', body: { id: b.dataset.revoke } }).catch((e) => toast(e.message, 'err')));
    side.querySelector('#bgpick')?.addEventListener('click', backdropModal);
    side.querySelector('#bosspick')?.addEventListener('change', async (e) => {
      try { await api(`/live/${id}`, { method: 'PATCH', body: { boss_id: e.target.value || null } }); toast(e.target.value ? 'Boss map loaded' : 'Boss cleared'); }
      catch (err) { toast(err.message, 'err'); }
    });
    side.querySelector('#load')?.addEventListener('click', loadModal);
    side.querySelector('#save')?.addEventListener('click', async (e) => {
      busy(e.currentTarget);
      try { await api(`/live/${id}/save`, { method: 'POST', body: { key, overwrite: 1, name: st.info.title } }); toast('Strategy saved'); }
      catch (err) { toast(err.message, 'err'); }
      busy(e.currentTarget, false);
    });
    side.querySelector('#saveas')?.addEventListener('click', saveAsModal);
  }

  // ---------------- Tokens ----------------
  function addToken(type, x, y) {
    const token = { id: uid(), type, x, y, label: type === 'text' ? 'Note' : type === 'boss' ? 'Boss' : '', size: 1 };
    send({ t: 'token.upsert', token, final: true });
    renderTokens();
    if (type === 'text') setTimeout(() => editLabel(token.id), 30);
  }
  function renderTokens() {
    const layer = view.querySelector('#tokens');
    if (!layer) return;
    const seen = new Set();
    for (const t of st.tokens.values()) {
      seen.add(t.id);
      let el = layer.querySelector(`[data-id="${CSS.escape(t.id)}"]`);
      const sig = `${t.type}|${t.label}|${t.size}`;
      if (!el) {
        el = document.createElement('div');
        el.className = `tok tok-${t.type}`;
        el.dataset.id = t.id;
        layer.appendChild(el);
      }
      if (el.dataset.sig !== sig) {
        el.dataset.sig = sig;
        const d = TOKEN_DEFS[t.type] || TOKEN_DEFS.add;
        el.style.setProperty('--s', (d.scale * t.size).toFixed(2));
        el.innerHTML = `${t.type === 'text' ? '' : `<div class="tok-ic">${tokenSvg(t.type)}</div>`}${t.label ? `<div class="tok-label">${esc(t.label)}</div>` : ''}`;
      }
      el.style.left = `${t.x * 100}%`;
      el.style.top = `${t.y * 100}%`;
    }
    layer.querySelectorAll('.tok').forEach((el) => { if (!seen.has(el.dataset.id)) el.remove(); });
  }
  function editLabel(tid) {
    const t = st.tokens.get(tid);
    if (!t || !canEdit()) return;
    const { el, close } = modal({
      title: `Label ${TOKEN_DEFS[t.type]?.label || 'token'}`,
      body: html`<div class="stack"><input id="lbl" value="${t.label}" maxlength="40" placeholder="e.g. a player name, 'MT', 'Stack here'" />
        <label class="field">Size<input id="sz" type="range" min="0.5" max="3" step="0.25" value="${t.size}" /></label></div>`,
      footer: html`<button class="btn danger" id="del">${icon('trash')}Remove</button><span style="flex:1"></span><button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="ok">Save</button>`,
    });
    const save = () => { send({ t: 'token.upsert', token: { ...t, label: el.querySelector('#lbl').value.trim(), size: Number(el.querySelector('#sz').value) }, final: true }); renderTokens(); close(); };
    el.querySelector('#ok').onclick = save;
    el.querySelector('#lbl').addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    el.querySelector('#del').onclick = () => { send({ t: 'token.remove', id: t.id }); renderTokens(); close(); };
  }

  // ---------------- Drawing ----------------
  let cv; let ctx; let boardEl;
  function resize() {
    if (!boardEl) return;
    const r = boardEl.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    boardEl.style.setProperty('--u', `${r.width / 100}px`);
    redraw();
  }
  function strokePath(s, W, H) {
    const pts = s.points;
    const lw = (s.width * W) / 1000;
    ctx.strokeStyle = s.color; ctx.fillStyle = s.color; ctx.lineWidth = lw; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = lw * 0.8;
    ctx.beginPath();
    if (s.arrow) {
      const [a, b] = [pts[0], pts[pts.length - 1]];
      const ax = a[0] * W; const ay = a[1] * H; const bx = b[0] * W; const by = b[1] * H;
      const ang = Math.atan2(by - ay, bx - ax);
      const head = Math.max(10, lw * 3.2);
      ctx.moveTo(ax, ay); ctx.lineTo(bx - Math.cos(ang) * head * 0.6, by - Math.sin(ang) * head * 0.6); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(bx, by);
      ctx.lineTo(bx - head * Math.cos(ang - 0.45), by - head * Math.sin(ang - 0.45));
      ctx.lineTo(bx - head * Math.cos(ang + 0.45), by - head * Math.sin(ang + 0.45));
      ctx.closePath(); ctx.fill();
      return;
    }
    if (pts.length === 1) { ctx.arc(pts[0][0] * W, pts[0][1] * H, lw / 2, 0, Math.PI * 2); ctx.fill(); return; }
    ctx.moveTo(pts[0][0] * W, pts[0][1] * H);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = ((pts[i][0] + pts[i + 1][0]) / 2) * W; const my = ((pts[i][1] + pts[i + 1][1]) / 2) * H;
      ctx.quadraticCurveTo(pts[i][0] * W, pts[i][1] * H, mx, my);
    }
    const l = pts[pts.length - 1]; ctx.lineTo(l[0] * W, l[1] * H);
    ctx.stroke();
  }
  function redraw() {
    if (!ctx) return;
    const W = cv.width; const H = cv.height;
    ctx.clearRect(0, 0, W, H);
    for (const s of st.strokes) strokePath(s, W, H);
    if (st.drawing) strokePath(st.drawing, W, H);
  }

  function pos(e) {
    const r = boardEl.getBoundingClientRect();
    return [Math.round(((e.clientX - r.left) / r.width) * 10000) / 10000, Math.round(((e.clientY - r.top) / r.height) * 10000) / 10000];
  }
  function distToSeg(p, a, b) {
    const ar = boardEl.clientWidth / boardEl.clientHeight;
    const px = p[0] * ar; const ax = a[0] * ar; const bx = b[0] * ar;
    const dx = bx - ax; const dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(px - (ax + t * dx), p[1] - (a[1] + t * dy));
  }
  function eraseAt(p) {
    for (const s of [...st.strokes].reverse()) {
      const pts = s.arrow ? [s.points[0], s.points[s.points.length - 1]] : s.points;
      const hit = pts.length === 1 ? distToSeg(p, pts[0], pts[0]) < 0.015 : pts.some((q, i) => i > 0 && distToSeg(p, pts[i - 1], q) < 0.012 + s.width / 2000);
      if (hit) { send({ t: 'stroke.remove', id: s.id }); redraw(); return; }
    }
  }

  function bindBoard() {
    boardEl = view.querySelector('#board');
    cv = view.querySelector('#cv');
    ctx = cv.getContext('2d');
    const ro = new ResizeObserver(resize);
    ro.observe(boardEl);
    updateCursor();

    boardEl.addEventListener('pointerdown', (e) => {
      if (!canEdit() || e.button !== 0) return;
      const p = pos(e);
      const tokEl = e.target.closest('.tok');
      if (st.tool === 'move' && tokEl) {
        const t = st.tokens.get(tokEl.dataset.id);
        if (!t) return;
        const now = Date.now();
        if (st.lastTap && st.lastTap.id === t.id && now - st.lastTap.at < 400) { st.lastTap = null; editLabel(t.id); e.preventDefault(); return; }
        st.lastTap = { id: t.id, at: now };
        st.dragging = { id: t.id, from: { x: t.x, y: t.y }, off: [p[0] - t.x, p[1] - t.y], el: tokEl };
        tokEl.classList.add('dragging');
        boardEl.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
      if (st.tool === 'pen' || st.tool === 'arrow') {
        st.drawing = { id: uid(), color: st.color, width: st.width, arrow: st.tool === 'arrow', points: [p] };
        boardEl.setPointerCapture(e.pointerId);
        redraw();
        e.preventDefault();
      }
      if (st.tool === 'eraser') {
        if (tokEl) { send({ t: 'token.remove', id: tokEl.dataset.id }); renderTokens(); }
        else eraseAt(p);
        st.erasing = true;
        boardEl.setPointerCapture(e.pointerId);
      }
    });
    boardEl.addEventListener('pointermove', (e) => {
      if (st.dragging) {
        const p = pos(e);
        const t = st.tokens.get(st.dragging.id);
        if (!t) return;
        const nt = { ...t, x: p[0] - st.dragging.off[0], y: p[1] - st.dragging.off[1] };
        st.tokens.set(nt.id, nt);
        st.dragging.el.style.left = `${nt.x * 100}%`; st.dragging.el.style.top = `${nt.y * 100}%`;
        const out = nt.x < -0.02 || nt.x > 1.02 || nt.y < -0.02 || nt.y > 1.02;
        st.dragging.el.classList.toggle('removing', out);
        send({ t: 'token.upsert', token: nt, final: false }, { local: false });
      } else if (st.drawing) {
        const p = pos(e);
        const pts = st.drawing.points;
        if (st.drawing.arrow) { st.drawing.points = [pts[0], p]; }
        else {
          const l = pts[pts.length - 1];
          if (Math.hypot(p[0] - l[0], p[1] - l[1]) > 0.002) pts.push(p);
        }
        redraw();
      } else if (st.erasing) eraseAt(pos(e));
    });
    const end = () => {
      if (st.dragging) {
        const d = st.dragging; st.dragging = null;
        d.el.classList.remove('dragging');
        const t = st.tokens.get(d.id);
        if (t && (t.x < -0.02 || t.x > 1.02 || t.y < -0.02 || t.y > 1.02)) { send({ t: 'token.remove', id: t.id }); renderTokens(); }
        else if (t) send({ t: 'token.upsert', token: t, final: true, from: d.from }, { local: false });
      }
      if (st.drawing) {
        const s = st.drawing; st.drawing = null;
        if (!(s.arrow && s.points.length < 2)) send({ t: 'stroke.add', stroke: s });
        redraw();
      }
      st.erasing = false;
    };
    boardEl.addEventListener('pointerup', end);
    boardEl.addEventListener('pointercancel', end);
    boardEl.addEventListener('dragover', (e) => { if (canEdit() && e.dataTransfer.types.includes('text/token')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    boardEl.addEventListener('drop', (e) => {
      const type = e.dataTransfer.getData('text/token');
      if (!type || !canEdit()) return;
      e.preventDefault();
      const [x, y] = pos(e);
      addToken(type, x, y);
    });
    // hover target for keyboard delete
    boardEl.addEventListener('pointerover', (e) => { const t = e.target.closest('.tok'); st.hover = t ? t.dataset.id : null; });
  }

  const onKey = (e) => {
    if (!canEdit() || e.target.closest('input,textarea,[contenteditable]') || document.querySelector('.modal-bg')) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); send({ t: 'undo' }, { local: false }); return; }
    if ((k === 'delete' || k === 'backspace') && st.hover) { send({ t: 'token.remove', id: st.hover }); st.hover = null; renderTokens(); return; }
    const map = { v: 'move', p: 'pen', a: 'arrow', e: 'eraser' };
    if (map[k] && !e.ctrlKey && !e.metaKey) setTool(map[k]);
    if (/^[1-7]$/.test(k)) { st.color = COLORS[Number(k) - 1]; drawTools(); }
  };
  document.addEventListener('keydown', onKey);

  // ---------------- Modals ----------------
  async function backdropModal() {
    const list = await api('/backdrops');
    const { el, close } = modal({
      title: 'Choose a map image', wide: true,
      body: html`<div class="bd-grid">${list.map((b) => html`<button class="bd" data-key="${b.key}"><img src="${b.url}" alt="" loading="lazy" /><span>${b.name}${b.instance_name ? html` <span class="dim">· ${b.instance_name}</span>` : ''}</span></button>`)}</div>
        ${can('raid_leader') ? html`<div class="card card-b mt stack" style="gap:10px"><b>Upload a boss room screenshot</b>
          <div class="row wrap"><input id="upname" placeholder="Name, e.g. Onyxia phase 2" style="flex:1;min-width:180px" />
          <select id="upinst" style="width:auto">${state.meta.instances.map((ins) => html`<option value="${ins.id}" ${ins.id === st.info.instance_id ? 'selected' : ''}>${ins.name}</option>`)}</select>
          <input type="file" id="upfile" accept="image/png,image/jpeg,image/webp" style="width:auto" /><button class="btn primary" id="upgo">${icon('plus')}Upload</button></div>
          <div class="hint">PNG, JPG or WebP up to 6 MB. Wide images (16:10) fit best.</div></div>` : ''}`,
    });
    el.querySelectorAll('[data-key]').forEach((b) => b.onclick = () => { send({ t: 'background', backdrop: b.dataset.key }, { local: false }); close(); });
    el.querySelector('#upgo')?.addEventListener('click', async (e) => {
      const f = el.querySelector('#upfile').files[0];
      if (!f) return toast('Choose an image file first', 'err');
      if (f.size > 6 * 1024 * 1024) return toast('Image is too large (max 6 MB)', 'err');
      busy(e.currentTarget);
      const data = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
      try {
        const up = await api('/backdrops', { method: 'POST', body: { name: el.querySelector('#upname').value || f.name, instance_id: el.querySelector('#upinst').value, data } });
        send({ t: 'background', backdrop: up.key }, { local: false });
        toast('Map uploaded'); close();
      } catch (err) { toast(err.message, 'err'); busy(e.currentTarget, false); }
    });
  }

  async function loadModal() {
    const list = await api('/strategies');
    const { el, close } = modal({
      title: 'Load a saved strategy', wide: true,
      body: list.length ? html`<div class="bd-grid">${list.map((s) => html`<button class="bd" data-sid="${s.id}"><img src="${s.backdrop_url}" alt="" loading="lazy" />
          <span><b>${s.name}</b><br /><span class="dim small">${s.instance_name || 'Any raid'} · ${s.token_count} tokens · ${s.author || ''}</span></span></button>`)}</div>`
        : html`<div class="empty">${icon('map')}<h3>No saved strategies yet</h3></div>`,
    });
    el.querySelectorAll('[data-sid]').forEach((b) => b.onclick = async () => {
      if ((st.tokens.size || st.strokes.length) && !(await confirmDialog('Replace the board?', 'The current tokens and drawings are replaced. You can undo this.', { danger: false, ok: 'Load' }))) return;
      const s = await api(`/strategies/${b.dataset.sid}`);
      send({ t: 'reset', state: s.data }, { local: false });
      send({ t: 'background', backdrop: s.backdrop }, { local: false });
      close();
      toast(`Loaded “${s.name}”`);
    });
  }

  function saveAsModal() {
    const { el, close } = modal({
      title: 'Save strategy',
      body: html`<label class="field">Name<input id="sname" value="${st.info.title}" maxlength="80" /></label>`,
      footer: html`<button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="ok">Save</button>`,
    });
    el.querySelector('#ok').onclick = async () => {
      try { await api(`/live/${id}/save`, { method: 'POST', body: { key, name: el.querySelector('#sname').value } }); toast('Strategy saved'); close(); }
      catch (e) { toast(e.message, 'err'); }
    };
  }

  // ---------------- Start ----------------
  render(view, '<div class="loading"><div class="spinner"></div></div>');
  try { await api(`/live/${id}`); }
  catch (e) {
    render(view, html`<div class="card empty">${icon('map')}<h3>Board not found</h3><p class="muted">${e.message}</p><a class="btn" href="${state.me ? '/strategies' : '/'}" data-link>Back</a></div>`);
    return null;
  }
  if (state.me) st.bossList = await api('/bosses').catch(() => []);
  connect();
  return () => { st.ended = true; es?.close(); document.removeEventListener('keydown', onKey); flush(); };
}

