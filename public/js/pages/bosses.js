// Manage raid bosses and the map image used for each boss on strategy boards.
import { state, api, can } from '../store.js';
import { html, render, icon, toast, confirmDialog, busy } from '../ui.js';

// Shrink big screenshots in the browser before upload (max 2400px wide, WebP or JPEG)
export async function imageToDataUrl(file, maxW = 2400) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('That file is not an image.')); i.src = url; });
    const scale = Math.min(1, maxW / img.naturalWidth);
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    let out = c.toDataURL('image/webp', 0.88);
    if (!out.startsWith('data:image/webp')) out = c.toDataURL('image/jpeg', 0.9);
    return out;
  } finally { URL.revokeObjectURL(url); }
}

export async function uploadBossImage(boss, file) {
  if (!file.type.startsWith('image/')) throw new Error('Choose an image file (PNG, JPG or WebP).');
  const data = await imageToDataUrl(file);
  const up = await api('/backdrops', { method: 'POST', body: { name: `${boss.name} map`, instance_id: boss.instance_id, data } });
  return api(`/bosses/${boss.id}`, { method: 'PATCH', body: { backdrop: up.key } });
}

export async function bossesPage(view) {
  if (!can('raid_leader')) {
    render(view, html`<div class="card empty">${icon('lock')}<h3>Raid leaders only</h3><p class="muted">Ask an officer to update boss maps.</p></div>`);
    return;
  }
  let bosses = await api('/bosses');
  const instances = state.meta.instances;

  function draw() {
    render(view, html`
      <div class="page-head">
        <div><div class="small muted"><a href="/strategies" data-link>Strategy boards</a> / Bosses</div>
          <h1>Raid bosses</h1><div class="sub">Each boss gets its own map on strategy boards. Upload a screenshot of the boss room to replace the stylised placeholder.</div></div>
      </div>
      ${instances.map((inst) => {
        const list = bosses.filter((b) => b.instance_id === inst.id);
        return html`<div class="card" style="margin-bottom:18px">
          <div class="card-h"><h3 class="grow">${inst.name}</h3><span class="small dim">${list.length} ${list.length === 1 ? 'boss' : 'bosses'} · ${inst.size}-man</span></div>
          <div class="card-b">
            <div class="boss-grid">${list.map((b, i) => html`
              <div class="boss-tile" data-boss="${b.id}">
                <label class="boss-img" title="Click or drop an image to set this boss's map">
                  ${b.backdrop_url ? html`<img src="${b.backdrop_url}" alt="" loading="lazy" />` : html`<div class="boss-noimg">${icon('map')}<span>No map yet</span></div>`}
                  <span class="boss-up">${icon('download')}${b.backdrop_url ? 'Replace map' : 'Upload map'}</span>
                  <input type="file" accept="image/png,image/jpeg,image/webp" data-upload="${b.id}" hidden />
                </label>
                <div class="row" style="gap:6px;padding:8px 4px 2px">
                  <span class="boss-num">${i + 1}</span>
                  <input class="title-input" style="flex:1;width:auto;color:var(--text)" value="${b.name}" data-name="${b.id}" maxlength="60" />
                </div>
                <div class="row" style="gap:2px;padding:0 2px 2px">
                  <button class="btn sm icon ghost" data-move="${b.id}" data-dir="-1" title="Move earlier" ${i === 0 ? 'disabled' : ''}>←</button>
                  <button class="btn sm icon ghost" data-move="${b.id}" data-dir="1" title="Move later" ${i === list.length - 1 ? 'disabled' : ''}>→</button>
                  ${b.backdrop ? html`<button class="btn sm ghost" data-clearimg="${b.id}" title="Go back to the raid's default map">Reset map</button>` : ''}
                  <button class="btn sm icon ghost right" data-del="${b.id}" title="Delete boss">${icon('trash')}</button>
                </div>
              </div>`)}
              <div class="boss-tile boss-add">
                <div class="stack" style="gap:8px;padding:14px">
                  <b>Add a boss</b>
                  <input placeholder="Boss name" maxlength="60" data-newname="${inst.id}" />
                  <button class="btn sm primary" data-add="${inst.id}">${icon('plus')}Add</button>
                </div>
              </div>
            </div>
          </div></div>`;
      })}`);

    view.querySelectorAll('[data-upload]').forEach((inp) => inp.onchange = async () => {
      const f = inp.files[0];
      if (!f) return;
      const b = bosses.find((x) => x.id === Number(inp.dataset.upload));
      const tile = inp.closest('.boss-tile');
      tile.classList.add('uploading');
      try { await uploadBossImage(b, f); toast(`Map set for ${b.name}`); bosses = await api('/bosses'); draw(); }
      catch (e) { toast(e.message, 'err'); tile.classList.remove('uploading'); }
    });
    // Drag-and-drop an image onto a tile
    view.querySelectorAll('.boss-img').forEach((lab) => {
      lab.addEventListener('dragover', (e) => { e.preventDefault(); lab.classList.add('over'); });
      lab.addEventListener('dragleave', () => lab.classList.remove('over'));
      lab.addEventListener('drop', async (e) => {
        e.preventDefault(); lab.classList.remove('over');
        const f = e.dataTransfer.files[0];
        if (!f) return;
        const b = bosses.find((x) => x.id === Number(lab.closest('.boss-tile').dataset.boss));
        lab.closest('.boss-tile').classList.add('uploading');
        try { await uploadBossImage(b, f); toast(`Map set for ${b.name}`); bosses = await api('/bosses'); draw(); }
        catch (err) { toast(err.message, 'err'); draw(); }
      });
    });
    view.querySelectorAll('[data-name]').forEach((inp) => inp.onchange = async () => {
      try { await api(`/bosses/${inp.dataset.name}`, { method: 'PATCH', body: { name: inp.value } }); toast('Renamed'); bosses = await api('/bosses'); }
      catch (e) { toast(e.message, 'err'); }
    });
    view.querySelectorAll('[data-clearimg]').forEach((b) => b.onclick = async () => {
      await api(`/bosses/${b.dataset.clearimg}`, { method: 'PATCH', body: { backdrop: '' } }); bosses = await api('/bosses'); draw();
    });
    view.querySelectorAll('[data-move]').forEach((btn) => btn.onclick = async () => {
      const b = bosses.find((x) => x.id === Number(btn.dataset.move));
      const list = bosses.filter((x) => x.instance_id === b.instance_id);
      const i = list.indexOf(b); const j = i + Number(btn.dataset.dir);
      [list[i], list[j]] = [list[j], list[i]];
      await api('/bosses/reorder', { method: 'POST', body: { ids: list.map((x) => x.id) } });
      bosses = await api('/bosses'); draw();
    });
    view.querySelectorAll('[data-del]').forEach((btn) => btn.onclick = async () => {
      const b = bosses.find((x) => x.id === Number(btn.dataset.del));
      if (!(await confirmDialog(`Delete ${b.name}?`, 'Saved strategies for this boss are kept, but no longer grouped under it.', { ok: 'Delete' }))) return;
      await api(`/bosses/${b.id}`, { method: 'DELETE' }); bosses = await api('/bosses'); draw();
    });
    view.querySelectorAll('[data-add]').forEach((btn) => {
      const inp = view.querySelector(`[data-newname="${btn.dataset.add}"]`);
      const add = async () => {
        if (!inp.value.trim()) return inp.focus();
        busy(btn);
        try { await api('/bosses', { method: 'POST', body: { instance_id: Number(btn.dataset.add), name: inp.value.trim() } }); bosses = await api('/bosses'); draw(); }
        catch (e) { toast(e.message, 'err'); busy(btn, false); }
      };
      btn.onclick = add;
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    });
  }
  draw();
}
