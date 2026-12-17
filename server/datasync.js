'use strict';
// Keeps game data current without code changes:
//  - WoWSims Forever database (items, bosses, who drops what): https://github.com/wowsims/forever (MIT), every 12 hours
//  - Best-in-slot tiers per spec from Wowhead's WoW: Forever BiS guides, falling back to wowtbc.gg, every 24 hours
// New bosses that appear in the data are added automatically; bosses an officer deleted stay deleted.
const { db, all, get, run, tx, getSettings, setSetting, audit } = require('./db');

const WOWSIMS_DB = 'https://raw.githubusercontent.com/wowsims/forever/master/assets/database/db.json';
const UA = 'Mozilla/5.0 (compatible; NobodysBusinessRaidSite/1.0; guild raid planner)';
const MIN_BOSS_DROPS = 3; // an NPC with fewer drops is treated as a rare/trash, not a boss

let state = { game: { state: 'idle' }, bis: { state: 'idle' } };
const saveState = () => setSetting('datasync_state', JSON.stringify(state));
try { state = { ...state, ...JSON.parse(getSettings().datasync_state || '{}') }; } catch { /* */ }
for (const k of ['game', 'bis']) if (state[k]?.state === 'running') state[k].state = 'idle';

const norm = (s) => String(s || '').toLowerCase().replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- WoWSims database ----------------
async function syncGameData({ force = false } = {}) {
  if (state.game.state === 'running') return state.game;
  state.game = { ...state.game, state: 'running', error: null };
  try {
    const headers = { 'User-Agent': UA };
    const etag = getSettings().wowsims_db_etag;
    if (etag && !force) headers['If-None-Match'] = etag;
    const res = await fetch(WOWSIMS_DB, { headers, signal: AbortSignal.timeout(60e3) });
    if (res.status === 304) {
      state.game = { ...state.game, state: 'ok', checked_at: new Date().toISOString(), note: 'No changes since last time' };
      linkBosses();
      saveState();
      return state.game;
    }
    if (!res.ok) throw new Error(`WoWSims data download failed (HTTP ${res.status})`);
    const data = await res.json();
    if (!Array.isArray(data.items) || !Array.isArray(data.npcs)) throw new Error('WoWSims data had an unexpected format');

    tx(() => {
      run('DELETE FROM wow_items'); run('DELETE FROM wow_npcs'); run('DELETE FROM item_drops');
      const ii = db.prepare('INSERT OR REPLACE INTO wow_items (id, name, quality, icon, type, hand_type, weapon_type, armor_type, phase) VALUES (?,?,?,?,?,?,?,?,?)');
      const id = db.prepare('INSERT OR IGNORE INTO item_drops (item_id, npc_id, zone_id) VALUES (?,?,?)');
      for (const it of data.items) {
        if (!it || !it.id || !it.name) continue;
        ii.run(it.id, it.name, it.quality ?? null, it.icon ?? null, it.type ?? null, it.handType ?? null, it.weaponType ?? null, it.armorType ?? null, it.phase ?? null);
        for (const src of it.sources || []) {
          const d = src && src.drop;
          if (d && d.zoneId) id.run(it.id, d.npcId || 0, d.zoneId);
        }
      }
      const inp = db.prepare('INSERT OR REPLACE INTO wow_npcs (id, name, zone_id) VALUES (?,?,?)');
      for (const n of data.npcs) if (n && n.id && n.name) inp.run(n.id, n.name, n.zoneId ?? null);
      // Zones: remember which game zone each raid instance is
      for (const z of data.zones || []) {
        if (!z || !z.id) continue;
        for (const inst of all('SELECT id, name, zone_id FROM instances')) {
          if (!inst.zone_id && norm(inst.name) === norm(z.name) && z.instanceType) run('UPDATE instances SET zone_id = ? WHERE id = ?', z.id, inst.id);
        }
      }
    });
    setSetting('wowsims_db_etag', res.headers.get('etag') || '');
    const added = linkBosses();
    state.game = {
      ...state.game, state: 'ok', error: null, updated_at: new Date().toISOString(), checked_at: new Date().toISOString(),
      items: get('SELECT COUNT(*) c FROM wow_items').c, drops: get('SELECT COUNT(*) c FROM item_drops').c,
      note: added.length ? `New bosses: ${added.join(', ')}` : null,
    };
    console.log(`[data] WoWSims data updated (${state.game.items} items)`);
  } catch (e) {
    console.warn('[data] game data sync failed:', e.message);
    state.game = { ...state.game, state: 'error', error: e.message, checked_at: new Date().toISOString() };
  }
  saveState();
  return state.game;
}

// Link our bosses to game NPCs by name, and add bosses that are new in the data
function linkBosses() {
  const ignored = new Set(JSON.parse(getSettings().boss_ignored_npcs || '[]'));
  const added = [];
  for (const inst of all('SELECT * FROM instances WHERE zone_id IS NOT NULL')) {
    const npcs = all(`SELECT d.npc_id, COUNT(*) n, n2.name FROM item_drops d JOIN wow_npcs n2 ON n2.id = d.npc_id
      WHERE d.zone_id = ? AND d.npc_id != 0 GROUP BY d.npc_id HAVING n >= ? ORDER BY n DESC`, inst.zone_id, MIN_BOSS_DROPS);
    const bosses = all('SELECT * FROM bosses WHERE instance_id = ?', inst.id);
    // Bosses already on the list link by name, whatever their drop count
    const zoneNpcs = all('SELECT DISTINCT d.npc_id, n2.name FROM item_drops d JOIN wow_npcs n2 ON n2.id = d.npc_id WHERE d.zone_id = ? AND d.npc_id != 0', inst.zone_id);
    for (const b of bosses.filter((x) => !x.npc_id)) {
      const m = zoneNpcs.find((n) => norm(n.name) === norm(b.name));
      if (m && !bosses.some((x) => x.npc_id === m.npc_id)) { run('UPDATE bosses SET npc_id = ? WHERE id = ?', m.npc_id, b.id); b.npc_id = m.npc_id; }
    }
    for (const npc of npcs) {
      if (bosses.some((b) => b.npc_id === npc.npc_id)) continue;
      const byName = bosses.find((b) => !b.npc_id && norm(b.name) === norm(npc.name));
      if (byName) { run('UPDATE bosses SET npc_id = ? WHERE id = ?', npc.npc_id, byName.id); continue; }
      if (ignored.has(npc.npc_id)) continue;
      const sort = (get('SELECT MAX(sort) m FROM bosses WHERE instance_id = ?', inst.id)?.m ?? -1) + 1;
      run('INSERT INTO bosses (instance_id, name, sort, npc_id) VALUES (?,?,?,?)', inst.id, npc.name, sort, npc.npc_id);
      audit(null, 'boss.added', `${npc.name} (${inst.name}, from WoWSims data)`);
      added.push(npc.name);
    }
  }
  return added;
}

// ---------------- Best in slot ----------------
// Wowhead guide paths per spec (all 28 checked against wowhead.com on 2026-12-17). Feral uses its own page names.
// A full https:// address is used as-is; otherwise it's /forever/guide/classes/<path>/bis-gear.
const WOWHEAD = {
  Warrior: { Protection: ['warrior/protection'], Arms: ['warrior/arms'], Fury: ['warrior/fury'] },
  Paladin: { Holy: ['paladin/holy'], Protection: ['paladin/protection'], Retribution: ['paladin/retribution'] },
  Hunter: { 'Beast Mastery': ['hunter/beast-mastery'], Marksmanship: ['hunter/marksmanship'], Survival: ['hunter/survival'] },
  Rogue: { Assassination: ['rogue/assassination'], Combat: ['rogue/combat'], Subtlety: ['rogue/subtlety'] },
  Priest: { Discipline: ['priest/discipline'], Holy: ['priest/holy'], Shadow: ['priest/shadow'] },
  Shaman: { Elemental: ['shaman/elemental'], Enhancement: ['shaman/enhancement'], Restoration: ['shaman/restoration'] },
  Mage: { Arcane: ['mage/arcane'], Fire: ['mage/fire'], Frost: ['mage/frost'] },
  Warlock: { Affliction: ['warlock/affliction'], Demonology: ['warlock/demonology'], Destruction: ['warlock/destruction'] },
  Druid: {
    Balance: ['druid/balance'], Restoration: ['druid/restoration'],
    'Feral (Bear)': ['https://www.wowhead.com/forever/guide/classes/druid/feral/bis-gear-tank'],
    'Feral (Cat)': ['https://www.wowhead.com/forever/guide/classes/druid/feral/bis-gear-dps'],
  },
};
const WOWTBC_SPEC = { 'Feral (Bear)': 'feral-tank', 'Feral (Cat)': 'feral-dps' };
const wowheadUrl = (slug) => (slug.startsWith('https://') ? slug : `https://www.wowhead.com/forever/guide/classes/${slug}/bis-gear`);
const wowtbcUrl = (cls, spec) => `https://wowtbc.gg/warcraftforever/bis-list/${WOWTBC_SPEC[spec] || spec.toLowerCase().replace(/[^a-z]+/g, '-')}-${cls.toLowerCase()}/`;

// Wowhead's tier words → a rank number (1 = best)
function tierOf(label) {
  const l = String(label || '').toLowerCase();
  if (!l || l.length > 40) return null;
  if (/\bbis\b|best in slot/.test(l)) return /alt/.test(l) ? 2 : 1;
  if (/\bgreat\b/.test(l)) return 3;
  if (/\bgood\b/.test(l)) return 4;
  if (/\boption\b|\bok\b|\bdecent\b|\bfiller\b/.test(l)) return 5;
  return null;
}
const stripMarkup = (s) => String(s).replace(/\[[^\]]*\]/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

// Reads Wowhead guide tables (rendered HTML or Wowhead markup): a rank cell plus an item cell per row
function parseWowhead(html) {
  const s = String(html).replace(/\\u0026/g, '&').replace(/\\\//g, '/').replace(/\\"/g, '"').replace(/\\n/g, '\n');
  const out = new Map();
  for (const chunk of s.split(/\[tr\]|<tr[\s>]/i).slice(1)) {
    const row = chunk.split(/\[\/tr\]|<\/tr>/i)[0];
    const cells = row.split(/\[\/td\]|<\/td>|\[\/th\]|<\/th>/i);
    let tier = null; let label = '';
    for (const c of cells) {
      if (/item=\d+/.test(c)) continue;
      const t = tierOf(stripMarkup(c));
      if (t) { tier = t; label = stripMarkup(c).slice(0, 40); break; }
    }
    if (!tier) continue;
    const itemCell = cells.find((c) => /item=\d+/.test(c));
    if (!itemCell) continue;
    for (const m of itemCell.matchAll(/item=(\d+)/g)) {
      const id = Number(m[1]);
      const prev = out.get(id);
      if (!prev || tier < prev.tier) out.set(id, { item_id: id, tier, label });
    }
  }
  return [...out.values()];
}

// wowtbc.gg lists one item per slot by name; match names against items the raids drop
function parseByNames(html) {
  const text = ` ${stripMarkup(html).toLowerCase()} `;
  const items = all(`SELECT DISTINCT i.id, i.name FROM wow_items i JOIN item_drops d ON d.item_id = i.id JOIN instances inst ON inst.zone_id = d.zone_id WHERE length(i.name) >= 5`);
  const out = [];
  for (const it of items) {
    const n = it.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`[^a-z']${n}[^a-z']`).test(text)) out.push({ item_id: it.id, tier: 1, label: 'BiS (wowtbc.gg)' });
  }
  return out;
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html' }, signal: AbortSignal.timeout(25e3) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function syncBis({ onlySpecId = null } = {}) {
  if (state.bis.state === 'running') return state.bis;
  state.bis = { ...state.bis, state: 'running', error: null };
  saveState();
  let ok = 0; let failed = 0;
  const specs = all(`SELECT s.id, s.name, c.name AS class_name FROM specs s JOIN classes c ON c.id = s.class_id ${onlySpecId ? 'WHERE s.id = ?' : ''} ORDER BY c.sort, s.name`, ...(onlySpecId ? [onlySpecId] : []));
  for (const sp of specs) {
    const src = get('SELECT * FROM bis_sources WHERE spec_id = ?', sp.id) || {};
    const candidates = (WOWHEAD[sp.class_name]?.[sp.name] || []).map(wowheadUrl);
    const urls = src.url_locked && src.url ? [src.url] : [...new Set([src.url, ...candidates].filter(Boolean))];
    let entries = []; let used = null; let source = null; let lastErr = null;
    for (const url of urls) {
      try {
        const html = await fetchText(url);
        const e = /wowtbc\.gg/.test(url) ? parseByNames(html) : parseWowhead(html);
        if (e.length >= 5) { entries = e; used = url; source = /wowtbc\.gg/.test(url) ? 'wowtbc.gg' : 'Wowhead'; break; }
        lastErr = `Found only ${e.length} ranked items at ${url}`;
      } catch (err) { lastErr = `${err.message} at ${url}`; }
      await sleep(1500);
    }
    if (!entries.length && !src.url_locked) {
      const url = wowtbcUrl(sp.class_name, sp.name);
      try {
        const e = parseByNames(await fetchText(url));
        if (e.length >= 3) { entries = e; used = url; source = 'wowtbc.gg'; }
        else lastErr = `${lastErr || ''}; wowtbc.gg: only ${e.length} items matched`.replace(/^; /, '');
      } catch (err) { lastErr = `${lastErr || ''}; wowtbc.gg: ${err.message}`.replace(/^; /, ''); }
    }
    tx(() => {
      if (entries.length) {
        run('DELETE FROM bis WHERE spec_id = ?', sp.id);
        for (const e of entries) run('INSERT OR REPLACE INTO bis (spec_id, item_id, tier, label) VALUES (?,?,?,?)', sp.id, e.item_id, e.tier, e.label);
      }
      run(`INSERT INTO bis_sources (spec_id, url, url_locked, source, item_count, fetched_at, error) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(spec_id) DO UPDATE SET url = COALESCE(excluded.url, bis_sources.url), source = COALESCE(excluded.source, bis_sources.source),
        item_count = CASE WHEN excluded.item_count > 0 THEN excluded.item_count ELSE bis_sources.item_count END,
        fetched_at = CASE WHEN excluded.item_count > 0 THEN excluded.fetched_at ELSE bis_sources.fetched_at END, error = excluded.error`,
      sp.id, used, src.url_locked ? 1 : 0, source, entries.length, entries.length ? new Date().toISOString() : null, entries.length ? null : lastErr);
    });
    entries.length ? ok++ : failed++;
    await sleep(2500); // be gentle with the guide sites
  }
  state.bis = { ...state.bis, state: failed && !ok ? 'error' : 'ok', checked_at: new Date().toISOString(), ok, failed, error: failed && !ok ? 'No BiS lists could be read. Check the addresses below.' : null };
  saveState();
  console.log(`[data] BiS lists: ${ok} updated, ${failed} failed`);
  return state.bis;
}

function setSpecUrl(specId, url) {
  const u = String(url || '').trim();
  if (u && !/^https:\/\/(www\.)?(wowhead\.com|wowtbc\.gg)\//.test(u)) { const e = new Error('Use a wowhead.com or wowtbc.gg address.'); e.status = 400; throw e; }
  run(`INSERT INTO bis_sources (spec_id, url, url_locked) VALUES (?,?,?) ON CONFLICT(spec_id) DO UPDATE SET url = excluded.url, url_locked = excluded.url_locked`, specId, u || null, u ? 1 : 0);
}

function start() {
  const due = (k, hours) => !state[k]?.checked_at || Date.now() - new Date(state[k].checked_at).getTime() > hours * 3600e3;
  setTimeout(async () => {
    if (process.env.DATA_SYNC === 'off') return;
    if (due('game', 12) || !get('SELECT 1 FROM wow_items LIMIT 1')) await syncGameData();
    if (due('bis', 24) || !get('SELECT 1 FROM bis LIMIT 1')) await syncBis();
  }, 20e3).unref();
  setInterval(() => { if (process.env.DATA_SYNC !== 'off') syncGameData(); }, 12 * 3600e3).unref();
  setInterval(() => { if (process.env.DATA_SYNC !== 'off') syncBis(); }, 24 * 3600e3).unref();
}

const status = () => ({
  ...state,
  sources: all(`SELECT s.id AS spec_id, s.name AS spec_name, s.role, c.name AS class_name, c.color, b.url, b.url_locked, b.source, b.item_count, b.fetched_at, b.error
    FROM specs s JOIN classes c ON c.id = s.class_id LEFT JOIN bis_sources b ON b.spec_id = s.id ORDER BY c.sort, s.name`)
    .map((r) => ({ ...r, url_locked: !!r.url_locked, candidates: (WOWHEAD[r.class_name]?.[r.spec_name] || []).map(wowheadUrl) })),
});

module.exports = { start, syncGameData, syncBis, linkBosses, setSpecUrl, status, parseWowhead, parseByNames, tierOf };
