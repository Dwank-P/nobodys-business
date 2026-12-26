'use strict';
// Keeps game data current without code changes:
//  - WoWSims Forever database (items, bosses, who drops what): https://github.com/wowsims/forever (MIT), every 12 hours
//  - Best-in-slot rankings per spec from wowtbc.gg (sim-ranked list per slot, rank 1 = BiS), falling back to Wowhead's
//    BiS guide tiers, every 24 hours
// New bosses that appear in the data are added automatically; bosses an officer deleted stay deleted.
const { db, all, get, run, tx, getSettings, setSetting, audit, DATA_DIR } = require('./db');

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
    // (no saved copy of the full file yet, e.g. after an update: download it again)
    if (etag && !force && require('node:fs').existsSync(require('node:path').join(DATA_DIR, 'wowsims-db.json'))) headers['If-None-Match'] = etag;
    const res = await fetch(WOWSIMS_DB, { headers, signal: AbortSignal.timeout(60e3) });
    if (res.status === 304) {
      state.game = { ...state.game, state: 'ok', checked_at: new Date().toISOString(), note: 'No changes since last time' };
      linkBosses();
      require('./tiertokens').ensureItems();
      await syncWowtbcLoot();
      await syncForeverJournal().catch((e) => console.warn('[data] foreverjournal.pro:', e.message));
      saveState();
      return state.game;
    }
    if (!res.ok) throw new Error(`WoWSims data download failed (HTTP ${res.status})`);
    const text = await res.text();
    const data = JSON.parse(text);
    if (!Array.isArray(data.items) || !Array.isArray(data.npcs)) throw new Error('WoWSims data had an unexpected format');
    // keep the whole file too: the raid gear sims send the sim each item's full data
    require('node:fs').writeFileSync(require('node:path').join(DATA_DIR, 'wowsims-db.json'), text);

    tx(() => {
      run('DELETE FROM wow_items'); run('DELETE FROM wow_npcs'); run('DELETE FROM item_drops');
      const ii = db.prepare('INSERT OR REPLACE INTO wow_items (id, name, quality, icon, type, hand_type, weapon_type, armor_type, phase, classes, set_name) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
      const id = db.prepare('INSERT OR IGNORE INTO item_drops (item_id, npc_id, zone_id) VALUES (?,?,?)');
      for (const it of data.items) {
        if (!it || !it.id || !it.name) continue;
        ii.run(it.id, it.name, it.quality ?? null, it.icon ?? null, it.type ?? null, it.handType ?? null, it.weaponType ?? null, it.armorType ?? null, it.phase ?? null,
          Array.isArray(it.classAllowlist) && it.classAllowlist.length ? it.classAllowlist.join(',') : null, it.setName || null);
        for (const src of it.sources || []) {
          const d = src && src.drop;
          if (d && d.zoneId) id.run(it.id, d.npcId || 0, d.zoneId);
        }
      }
      saveEnchants(data);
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
    const extra = await syncWowtbcLoot();
    added.push(...extra.added);
    const journal = await syncForeverJournal().catch((e) => { console.warn('[data] foreverjournal.pro:', e.message); return { added: [] }; });
    added.push(...journal.added);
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

// Bosses known to be in a raid that the WoWSims data doesn't have yet (no loot recorded), in encounter order:
// each goes after the boss named before it. They link to WoWSims by name once it has them.
const KNOWN_BOSSES = {
  'Barrow Deeps': ["Del'lynar Songwood", 'Sonya Darkhallow'],
};

// Link our bosses to game NPCs by name, and add bosses that are new in the data
// enchants: the armory reports effect ids, BiS lists name an enchant's item or spell, so keep all three to match them
function saveEnchants(data) {
  const ie = db.prepare('INSERT OR REPLACE INTO wow_enchants (effect_id, item_id, spell_id, apply_spells, name) VALUES (?,?,?,?,?)');
  run('DELETE FROM wow_enchants');
  for (const e of data.enchants || []) if (e && e.effectId) ie.run(e.effectId, e.itemId || null, e.spellId || null, (e.applySpellIds || []).join(',') || null, e.name || null);
}
// items stored before classes and sets were kept: fill them in from the saved WoWSims file instead of waiting for a sync
function backfillItemInfo() {
  const needItems = get('SELECT 1 FROM wow_items LIMIT 1') && !get('SELECT 1 FROM wow_items WHERE classes IS NOT NULL OR set_name IS NOT NULL LIMIT 1');
  const needEnchants = !get('SELECT 1 FROM wow_enchants LIMIT 1');
  if (!needItems && !needEnchants) return;
  const file = require('node:path').join(DATA_DIR, 'wowsims-db.json');
  if (!require('node:fs').existsSync(file)) return;
  const data = JSON.parse(require('node:fs').readFileSync(file, 'utf8'));
  if (needEnchants) tx(() => saveEnchants(data));
  if (!needItems) return;
  const up = db.prepare('UPDATE wow_items SET classes = ?, set_name = ? WHERE id = ?');
  tx(() => { for (const it of data.items || []) if (it && it.id && (it.classAllowlist?.length || it.setName)) up.run(it.classAllowlist?.length ? it.classAllowlist.join(',') : null, it.setName || null, it.id); });
}

function linkBosses() {
  const ignored = new Set(JSON.parse(getSettings().boss_ignored_npcs || '[]'));
  const ignoredNames = new Set(JSON.parse(getSettings().boss_ignored_names || '[]'));
  const added = [];
  for (const [instName, names] of Object.entries(KNOWN_BOSSES)) {
    const inst = get('SELECT * FROM instances WHERE name = ?', instName);
    if (!inst) continue;
    for (const name of names) {
      const have = all('SELECT name FROM bosses WHERE instance_id = ?', inst.id);
      if (have.some((b) => norm(b.name) === norm(name)) || ignoredNames.has(`${inst.id}:${name.toLowerCase()}`)) continue;
      const sort = (get('SELECT MAX(sort) m FROM bosses WHERE instance_id = ?', inst.id)?.m ?? -1) + 1;
      run('INSERT INTO bosses (instance_id, name, sort) VALUES (?,?,?)', inst.id, name, sort);
      audit(null, 'boss.added', `${name} (${inst.name}, known boss with no loot data yet)`);
      added.push(name);
    }
  }
  for (const inst of all('SELECT * FROM instances WHERE zone_id IS NOT NULL')) {
    const npcs = all(`SELECT d.npc_id, COUNT(*) n, n2.name FROM item_drops d JOIN wow_npcs n2 ON n2.id = d.npc_id
      WHERE d.zone_id = ? AND d.npc_id != 0 GROUP BY d.npc_id HAVING n >= ? ORDER BY n DESC`, inst.zone_id, MIN_BOSS_DROPS);
    const bosses = all('SELECT * FROM bosses WHERE instance_id = ?', inst.id);
    // Bosses already on the list link by name, whatever their drop count
    const zoneNpcs = all('SELECT DISTINCT d.npc_id, n2.name FROM item_drops d JOIN wow_npcs n2 ON n2.id = d.npc_id WHERE d.zone_id = ? AND d.npc_id != 0', inst.zone_id);
    for (const b of bosses.filter((x) => !(x.npc_id > 0))) {
      const m = zoneNpcs.find((n) => norm(n.name) === norm(b.name));
      if (m && !bosses.some((x) => x.npc_id === m.npc_id)) { run('UPDATE bosses SET npc_id = ? WHERE id = ?', m.npc_id, b.id); b.npc_id = m.npc_id; }
    }
    const extra = new Set(bosses.flatMap((b) => JSON.parse(b.extra_npcs || '[]')));
    for (const npc of npcs) {
      if (bosses.some((b) => b.npc_id === npc.npc_id) || extra.has(npc.npc_id)) continue;
      const byName = bosses.find((b) => !(b.npc_id > 0) && norm(b.name) === norm(npc.name));
      if (byName) { run('UPDATE bosses SET npc_id = ? WHERE id = ?', npc.npc_id, byName.id); continue; }
      if (ignored.has(npc.npc_id)) continue;
      const sort = (get('SELECT MAX(sort) m FROM bosses WHERE instance_id = ?', inst.id)?.m ?? -1) + 1;
      run('INSERT INTO bosses (instance_id, name, sort, npc_id) VALUES (?,?,?,?)', inst.id, npc.name, sort, npc.npc_id);
      audit(null, 'boss.added', `${npc.name} (${inst.name}, from WoWSims data)`);
      added.push(npc.name);
    }
  }
  copyEncounterDrops();
  return added;
}
// a merged encounter's loot: the other NPCs' drops count as the boss's own
function copyEncounterDrops() {
  for (const b of all("SELECT * FROM bosses WHERE extra_npcs IS NOT NULL AND extra_npcs != '[]' AND npc_id IS NOT NULL")) {
    const ids = JSON.parse(b.extra_npcs || '[]').filter((x) => Number.isInteger(x));
    if (ids.length) run(`INSERT OR IGNORE INTO item_drops (item_id, npc_id, zone_id) SELECT item_id, ?, zone_id FROM item_drops WHERE npc_id IN (${ids.map(() => '?').join(',')})`, b.npc_id, ...ids);
  }
}
// Bosses that fight together ("Ravus and Darlissa") become one boss named for the encounter: the first one on our
// list keeps its place, notes, strategies and map; the others' notes and strategies move to it, and their NPCs'
// loot counts as its own.
function mergeEncounter(name, list) {
  list.sort((a, b) => a.sort - b.sort || a.id - b.id);
  const [keep, ...rest] = list;
  const extra = new Set(JSON.parse(keep.extra_npcs || '[]'));
  tx(() => {
    for (const r of rest) {
      if (r.npc_id) extra.add(r.npc_id);
      JSON.parse(r.extra_npcs || '[]').forEach((x) => extra.add(x));
      run('UPDATE boss_notes SET boss_id = ? WHERE boss_id = ?', keep.id, r.id);
      run('UPDATE strategies SET boss_id = ? WHERE boss_id = ?', keep.id, r.id);
      if (!keep.backdrop && r.backdrop) run('UPDATE bosses SET backdrop = ? WHERE id = ?', r.backdrop, keep.id);
      if (r.notes && r.notes !== keep.notes) run("UPDATE bosses SET notes = TRIM(COALESCE(notes, '') || char(10) || char(10) || ?) WHERE id = ?", r.notes, keep.id);
      run('DELETE FROM bosses WHERE id = ?', r.id);
    }
    run('UPDATE bosses SET name = ?, extra_npcs = ? WHERE id = ?', name, JSON.stringify([...extra]), keep.id);
  });
  audit(null, 'boss.merged', `${list.map((b) => b.name).join(' + ')} → ${name} (one encounter, per wowtbc.gg)`);
  copyEncounterDrops();
  return get('SELECT * FROM bosses WHERE id = ?', keep.id);
}

// ---------------- Extra loot from wowtbc.gg ----------------
// WoWSims knows every item but not always who drops it (new bosses, like those behind the Barrow Deeps door).
// wowtbc.gg's loot tables record drops as players find them, so after each WoWSims load we add the drops it lists
// for items WoWSims has. A boss WoWSims doesn't have yet gets a stand-in id (minus its own id) to hang drops on;
// once WoWSims has it, the boss links to the real one by name.
const WOWTBC_LOOT = (slug) => `https://wowtbc.gg/page-data/warcraftforever/loot-tables/raids/${slug}/page-data.json`;
async function syncWowtbcLoot() {
  const out = { added: [], merged: [], drops: 0, error: null };
  const ignoredNames = new Set(JSON.parse(getSettings().boss_ignored_names || '[]'));
  for (const inst of all('SELECT * FROM instances WHERE zone_id IS NOT NULL')) {
    const slug = inst.name.toLowerCase().replace(/'/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    let data;
    try { data = JSON.parse(await fetchText(WOWTBC_LOOT(slug))); } catch (e) { if (!/404/.test(e.message)) out.error = e.message; continue; }
    const lists = data?.result?.pageContext?.loot || [];
    for (const list of lists) {
      for (const b of list.bosses || []) {
        const items = (b.items || []).map(Number).filter((id) => get('SELECT 1 FROM wow_items WHERE id = ?', id));
        if (!b.name || /^(unknown|trash)$/i.test(b.name) || !items.length) continue;
        const ours = () => all('SELECT * FROM bosses WHERE instance_id = ?', inst.id);
        // "Ravus and Darlissa" is one encounter: if our list has them apart, they become one boss
        let targets = ours().filter((x) => norm(x.name) === norm(b.name));
        if (!targets.length) {
          const parts = b.name.split(/\s+(?:and|&)\s+|\s*,\s*/i);
          if (parts.length > 1) targets = ours().filter((x) => parts.some((p) => norm(p) === norm(x.name)));
          if (targets.length > 1) { targets = [mergeEncounter(b.name, targets)]; out.merged.push(b.name); }
        }
        if (!targets.length) {
          if (ignoredNames.has(`${inst.id}:${b.name.toLowerCase()}`)) continue;
          const sort = (get('SELECT MAX(sort) m FROM bosses WHERE instance_id = ?', inst.id)?.m ?? -1) + 1;
          const id = Number(run('INSERT INTO bosses (instance_id, name, sort) VALUES (?,?,?)', inst.id, b.name, sort).lastInsertRowid);
          audit(null, 'boss.added', `${b.name} (${inst.name}, from wowtbc.gg loot tables)`);
          out.added.push(b.name);
          targets = [get('SELECT * FROM bosses WHERE id = ?', id)];
        }
        for (const t of targets) {
          let npc = t.npc_id;
          if (!npc) { npc = -t.id; run('UPDATE bosses SET npc_id = ? WHERE id = ?', npc, t.id); }
          for (const item of items) out.drops += run('INSERT OR IGNORE INTO item_drops (item_id, npc_id, zone_id) VALUES (?,?,?)', item, npc, inst.zone_id).changes;
        }
      }
    }
  }
  state.game = { ...state.game, extra_drops: out.drops, extra_error: out.error };
  return out;
}

// ---------------- foreverjournal.pro (the Dungeon Journal addon's site) ----------------
// Its loot comes from players' loot windows (the addon's companion app) and is checked before it's listed, so new raid
// drops show there well before the datamined sources. Each raid page lists bosses in order: a section per boss with a
// portrait named after the boss's npc id (/journal/portraits/<npc>.webp), then its items as links to /item/<id>-<slug>.
const JOURNAL_RAID = (slug) => `https://foreverjournal.pro/raid/${slug}`;
const stripTags = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#0?39;|&apos;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const RARITY = { poor: 0, common: 1, uncommon: 2, rare: 3, epic: 4, legendary: 5 };
// html -> [{ name, npc, items: [{ id, name, quality }] }]. Tolerant of layout: walks the page in order, starting a boss at
// each boss section (id="boss-N") or portrait, and giving it the item links that follow.
function parseJournalRaid(html) {
  const body = String(html).replace(/<(script|style|nav|header|footer)\b[\s\S]*?<\/\1>/gi, ' ');
  // (portraits may sit in an <img> with its alt text before or after, and image paths may be URL-encoded)
  const re = /id=["']boss-(\d+)["']|<img\b([^>]*?journal(?:\/|%2F)portraits(?:\/|%2F)(\d+)\.webp[^>]*)>|<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>|<a\b([^>]*?)href=["'](?:https?:\/\/foreverjournal\.pro)?\/item\/(\d+)(?:-[^"']*)?["']([^>]*)>([\s\S]*?)<\/a>/gi;
  const bosses = [];
  let cur = null;
  const useSections = /id=["']boss-\d+["']/i.test(body);
  const start = () => { cur = { name: null, npc: null, items: [], seen: new Set() }; bosses.push(cur); };
  for (let m; (m = re.exec(body));) {
    if (m[1] !== undefined) { start(); continue; }
    if (m[3] !== undefined) {
      if (!useSections && (!cur || cur.npc || cur.items.length)) start();
      if (cur && !cur.npc) cur.npc = Number(m[3]);
      const alt = (m[2].match(/\balt=(["'])(.*?)\1/i) || [])[2];
      if (cur && !cur.name && alt) cur.name = stripTags(alt);
      continue;
    }
    if (m[4] !== undefined) { const t = stripTags(m[4]); if (cur && !cur.name && t && !cur.items.length) cur.name = t; continue; }
    if (!cur) continue;
    const id = Number(m[6]);
    const name = stripTags(m[8]);
    const cls = `${m[5]} ${m[7]}`;
    const q = (cls.match(/\bq([0-5])\b/) || [])[1] ?? Object.entries(RARITY).find(([k]) => new RegExp(`\\b(?:text-|quality-|rarity-)?${k}\\b`, 'i').test(cls))?.[1];
    const prev = cur.items.find((x) => x.id === id);
    if (prev) { if (!prev.name && name) prev.name = name; if (prev.quality === null && q !== undefined) prev.quality = Number(q); continue; }
    cur.items.push({ id, name: name || null, quality: q === undefined ? null : Number(q) });
  }
  return bosses.filter((b) => b.items.length && (b.name || b.npc)).map(({ seen, ...b }) => b);
}
async function syncForeverJournal() {
  const out = { added: [], merged: [], drops: 0, items: 0, bosses: 0, error: null };
  const ignoredNames = new Set(JSON.parse(getSettings().boss_ignored_names || '[]'));
  const ignoredNpcs = new Set(JSON.parse(getSettings().boss_ignored_npcs || '[]').map(Number));
  for (const inst of all('SELECT * FROM instances WHERE zone_id IS NOT NULL')) {
    const slug = inst.name.toLowerCase().replace(/'/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    let page;
    try { page = parseJournalRaid(await fetchText(JOURNAL_RAID(slug))); } catch (e) { if (!/404/.test(e.message)) out.error = `${inst.name}: ${e.message}`; continue; }
    if (!page.length || page.length > 40) { if (page.length) out.error = `${inst.name}: couldn't read the page (${page.length} bosses)`; continue; }
    for (const b of page) {
      if (b.name && /^(trash|all bosses|shared|world drops?)$/i.test(b.name)) continue;
      const ours = () => all('SELECT * FROM bosses WHERE instance_id = ?', inst.id);
      const npcOf = (x) => [x.npc_id, ...JSON.parse(x.extra_npcs || '[]')].map(Number);
      // the same boss by npc id, then by name; "Ravus and Darlissa" joins the two if our list has them apart
      let targets = b.npc ? ours().filter((x) => npcOf(x).includes(b.npc)) : [];
      if (!targets.length && b.name) targets = ours().filter((x) => norm(x.name) === norm(b.name));
      if (!targets.length && b.name) {
        const parts = b.name.split(/\s+(?:and|&)\s+|\s*,\s*/i);
        if (parts.length > 1) targets = ours().filter((x) => parts.some((p) => norm(p) === norm(x.name)));
        if (targets.length > 1) { targets = [mergeEncounter(b.name, targets)]; out.merged.push(b.name); }
      }
      if (!targets.length) {
        if (!b.name || ignoredNames.has(`${inst.id}:${b.name.toLowerCase()}`) || (b.npc && ignoredNpcs.has(b.npc))) continue;
        if (b.npc && get('SELECT 1 FROM bosses WHERE npc_id = ?', b.npc)) continue; // that npc is already a boss somewhere else
        const sort = (get('SELECT MAX(sort) m FROM bosses WHERE instance_id = ?', inst.id)?.m ?? -1) + 1;
        const id = Number(run('INSERT INTO bosses (instance_id, name, npc_id, sort) VALUES (?,?,?,?)', inst.id, b.name, b.npc || null, sort).lastInsertRowid);
        audit(null, 'boss.added', `${b.name} (${inst.name}, from foreverjournal.pro)`);
        out.added.push(b.name);
        targets = [get('SELECT * FROM bosses WHERE id = ?', id)];
      }
      out.bosses++;
      for (const it of b.items) {
        // items nobody else has listed yet: keep their name (and rarity when the page shows it) so they show everywhere
        if (!get('SELECT 1 FROM wow_items WHERE id = ?', it.id)) {
          if (!it.name) continue;
          out.items += run('INSERT OR IGNORE INTO wow_items (id, name, quality) VALUES (?,?,?)', it.id, it.name, it.quality).changes;
        }
      }
      for (const t of targets) {
        let npc = t.npc_id;
        if (!npc) { npc = -t.id; run('UPDATE bosses SET npc_id = ? WHERE id = ?', npc, t.id); }
        for (const it of b.items) if (get('SELECT 1 FROM wow_items WHERE id = ?', it.id)) out.drops += run('INSERT OR IGNORE INTO item_drops (item_id, npc_id, zone_id) VALUES (?,?,?)', it.id, npc, inst.zone_id).changes;
      }
    }
  }
  state.game = { ...state.game, journal_bosses: out.bosses, journal_drops: out.drops, journal_items: out.items, journal_error: out.error };
  console.log(`[data] foreverjournal.pro: ${out.bosses} bosses read, ${out.drops} new drops, ${out.items} new items${out.added.length ? `, new bosses ${out.added.join(', ')}` : ''}${out.error ? ` (${out.error})` : ''}`);
  return out;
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
const wowtbcSlug = (cls, spec) => `${WOWTBC_SPEC[spec] || spec.toLowerCase().replace(/[^a-z]+/g, '-')}-${cls.toLowerCase()}`;
// wowtbc.gg is a Gatsby site: each list's data sits in /page-data/<path>/page-data.json
const wowtbcData = (slug) => `https://wowtbc.gg/page-data/warcraftforever/bis-list/${slug}/page-data.json`;
function toWowtbcData(url) {
  const m = String(url).match(/wowtbc\.gg\/(?:page-data\/)?(warcraftforever\/bis-list\/[a-z-]+)/);
  return m ? `https://wowtbc.gg/page-data/${m[1]}/page-data.json` : url;
}

// wowtbc.gg ranked lists: per slot, items in order (first = BiS), each with a sim delta vs the best
function parseWowtbc(text) {
  const bl = JSON.parse(text)?.result?.pageContext?.bisList;
  if (!bl) return [];
  const phases = Object.keys(bl).filter((k) => /^t\d+$/.test(k)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const phase = bl[phases[phases.length - 1]] || bl['pre-raid'];
  if (!phase?.gear) return [];
  const out = new Map();
  // per slot, each listed item with its % behind the best: no delta (the top pick) or 0 is equal best, so ties are all
  // BiS; others rank by how far behind they are. Enchants: one per slot.
  const slots = [];
  const lists = { ...phase.gear, ...(Array.isArray(phase.offHandOptions) && phase.offHandOptions.length ? { 'off hand': phase.offHandOptions } : {}) };
  for (const [slot, list] of Object.entries(lists)) {
    // simmed lists give alternatives a % (delta); others (healers) give none, so their order is the ranking: each place
    // down counts as 0.5% behind
    const raw = (Array.isArray(list) ? list : []).filter((it) => it?.id);
    const simmed = raw.some((it) => it.alternative && typeof it.delta === 'number');
    const rows = raw.map((it, i) => ({ id: Number(it.id), pos: i + 1, delta: simmed ? (typeof it.delta === 'number' && it.alternative ? it.delta : 0) : -0.5 * i }));
    // the best is the highest-rated entry (sometimes an alternative rated above wowtbc's top pick); ties share a rank
    const steps = [...new Set(rows.map((r) => r.delta))].sort((a, b) => b - a);
    const top = steps[0] ?? 0;
    for (const r of rows) {
      slots.push({ kind: 'gear', slot, item_id: r.id, delta: r.delta, position: simmed ? null : r.pos });
      const rank = steps.indexOf(r.delta) + 1;
      const label = rank === 1 ? 'BiS' : simmed ? `Rank ${rank} (-${Math.round((top - r.delta) * 100) / 100}%)` : `Rank ${rank}`;
      const prev = out.get(r.id);
      if (!prev || rank < prev.tier) out.set(r.id, { item_id: r.id, tier: rank, label });
    }
  }
  for (const [slot, e] of Object.entries(phase.enchants || {})) {
    for (const x of Array.isArray(e) ? e : [e]) if (x?.id) slots.push({ kind: 'enchant', slot, item_id: Number(x.id), delta: 0 });
  }
  const res = [...out.values()];
  res.slots = slots;
  return res;
}
const wowheadUrl = (slug) => (slug.startsWith('https://') ? slug : `https://www.wowhead.com/forever/guide/classes/${slug}/bis-gear`);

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

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html,application/json' }, signal: AbortSignal.timeout(25e3) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

const SOURCES = ['wowtbc', 'wowhead'];
const SOURCE_NAME = { wowtbc: 'wowtbc.gg', wowhead: 'Wowhead' };
const autoUrls = (source, sp) => (source === 'wowtbc' ? [wowtbcData(wowtbcSlug(sp.class_name, sp.name))] : (WOWHEAD[sp.class_name]?.[sp.name] || []).map(wowheadUrl));
const defaultSource = () => (getSettings().bis_default_source === 'wowhead' ? 'wowhead' : 'wowtbc');

// Reads both lists for every spec and keeps them side by side
async function syncBis({ onlySpecId = null, onlySource = null } = {}) {
  if (state.bis.state === 'running') return state.bis;
  state.bis = { ...state.bis, state: 'running', error: null };
  saveState();
  const counts = { wowtbc: 0, wowhead: 0 }; let failed = 0;
  const specs = all(`SELECT s.id, s.name, c.name AS class_name FROM specs s JOIN classes c ON c.id = s.class_id ${onlySpecId ? 'WHERE s.id = ?' : ''} ORDER BY c.sort, s.name`, ...(onlySpecId ? [onlySpecId] : []));
  for (const sp of specs) {
    for (const source of onlySource ? [onlySource] : SOURCES) {
      const st = get('SELECT * FROM bis_status WHERE spec_id = ? AND source = ?', sp.id, source) || {};
      const urls = st.url_locked && st.url ? [source === 'wowtbc' ? toWowtbcData(st.url) : st.url] : autoUrls(source, sp);
      let entries = []; let used = null; let lastErr = urls.length ? null : 'No page known for this spec';
      for (const url of urls) {
        try {
          const text = await fetchText(url);
          const e = source === 'wowtbc' ? parseWowtbc(text) : parseWowhead(text);
          if (e.length >= 5) { entries = e; used = url; break; }
          lastErr = `Found only ${e.length} ranked items at ${url}`;
        } catch (err) { lastErr = `${err.message} at ${url}`; }
        await sleep(1500);
      }
      tx(() => {
        if (entries.length) {
          run('DELETE FROM bis_ranks WHERE spec_id = ? AND source = ?', sp.id, source);
          for (const e of entries) run('INSERT OR REPLACE INTO bis_ranks (spec_id, item_id, source, tier, label) VALUES (?,?,?,?,?)', sp.id, e.item_id, source, e.tier, e.label);
          if (entries.slots) {
            run('DELETE FROM bis_slots WHERE spec_id = ? AND source = ?', sp.id, source);
            for (const x of entries.slots) run('INSERT OR REPLACE INTO bis_slots (spec_id, source, kind, slot, item_id, delta, position) VALUES (?,?,?,?,?,?,?)', sp.id, source, x.kind, x.slot, x.item_id, x.delta, x.position ?? null);
          }
        }
        run(`INSERT INTO bis_status (spec_id, source, url, url_locked, item_count, fetched_at, error) VALUES (?,?,?,?,?,?,?)
          ON CONFLICT(spec_id, source) DO UPDATE SET url = COALESCE(excluded.url, bis_status.url),
          item_count = CASE WHEN excluded.item_count > 0 THEN excluded.item_count ELSE bis_status.item_count END,
          fetched_at = CASE WHEN excluded.item_count > 0 THEN excluded.fetched_at ELSE bis_status.fetched_at END, error = excluded.error`,
        sp.id, source, used, st.url_locked ? 1 : 0, entries.length, entries.length ? new Date().toISOString() : null, entries.length ? null : lastErr);
      });
      entries.length ? counts[source]++ : failed++;
      await sleep(2000); // be gentle with the guide sites
    }
  }
  const ok = counts.wowtbc + counts.wowhead;
  require('./gearscore').clearLists();
  state.bis = { ...state.bis, state: failed && !ok ? 'error' : 'ok', checked_at: new Date().toISOString(), counts, failed, error: failed && !ok ? 'No BiS lists could be read. Check the addresses below.' : null };
  saveState();
  console.log(`[data] BiS lists: wowtbc.gg ${counts.wowtbc}, Wowhead ${counts.wowhead}, ${failed} failed`);
  return state.bis;
}

function setSpecUrl(specId, source, url) {
  if (!SOURCES.includes(source)) { const e = new Error('Unknown source.'); e.status = 400; throw e; }
  const u = String(url || '').trim();
  const ok = source === 'wowtbc' ? /^https:\/\/(www\.)?wowtbc\.gg\//.test(u) : /^https:\/\/(www\.)?wowhead\.com\//.test(u);
  if (u && !ok) { const e = new Error(`Use a ${SOURCE_NAME[source]} address.`); e.status = 400; throw e; }
  run(`INSERT INTO bis_status (spec_id, source, url, url_locked) VALUES (?,?,?,?) ON CONFLICT(spec_id, source) DO UPDATE SET url = excluded.url, url_locked = excluded.url_locked`,
    specId, source, u || null, u ? 1 : 0);
}

// how often each refresh runs, in hours (Admin → Game data; 0 = off). Items and loot also cover wowtbc.gg's and
// foreverjournal.pro's loot; WoWSims answers "no change" cheaply. BiS reads 56 pages one at a time, so a bit less often.
const REFRESH_DEFAULT = { game: 1, bis: 3 };
const BIS_SLOTS_VERSION = '2';
function refreshHours(k) {
  const raw = getSettings()[`${k}_refresh_hours`];
  const v = Number(raw);
  return raw === undefined || raw === null || raw === '' || !Number.isFinite(v) || v < 0 ? REFRESH_DEFAULT[k] : v;
}
function start() {
  const due = (k) => { const h = refreshHours(k); return h > 0 && (!state[k]?.checked_at || Date.now() - new Date(state[k].checked_at).getTime() > h * 3600e3); };
  setTimeout(async () => {
    if (process.env.DATA_SYNC === 'off') return;
    if (due('game') || !get('SELECT 1 FROM wow_items LIMIT 1')) await syncGameData();
    // also when the per-slot lists (gear scores) haven't been saved yet, e.g. right after the update that added them
    if (due('bis') || !get('SELECT 1 FROM bis_ranks LIMIT 1')) await syncBis();
    // or when they were saved by an older version (BIS_SLOTS_VERSION: 2 = lists without sim %s ranked by place)
    else if (get("SELECT 1 FROM bis_ranks WHERE source = 'wowtbc' LIMIT 1") && (!get("SELECT 1 FROM bis_slots WHERE source = 'wowtbc' LIMIT 1") || getSettings().bis_slots_version !== BIS_SLOTS_VERSION)) {
      await syncBis({ onlySource: 'wowtbc' });
    }
    if (get("SELECT 1 FROM bis_slots WHERE source = 'wowtbc' LIMIT 1")) setSetting('bis_slots_version', BIS_SLOTS_VERSION);
  }, 20e3).unref();
  try { linkBosses(); } catch (e) { console.warn('[data] bosses:', e.message); }
  try { backfillItemInfo(); require('./tiertokens').ensureItems(); } catch (e) { console.warn('[data] items:', e.message); }
  // check every 5 minutes whether a refresh is due, so a changed schedule applies soon and redeploys don't put it off
  setInterval(() => {
    if (process.env.DATA_SYNC === 'off') return;
    if (due('game') && state.game?.state !== 'running') syncGameData().catch(() => {});
    if (due('bis') && state.bis?.state !== 'running') syncBis().catch(() => {});
  }, 5 * 60e3).unref();
}

const status = () => {
  const rows = all(`SELECT s.id AS spec_id, s.name AS spec_name, c.name AS class_name, c.color FROM specs s JOIN classes c ON c.id = s.class_id ORDER BY c.sort, s.name`);
  const st = all('SELECT * FROM bis_status');
  return {
    ...state, default_source: defaultSource(),
    sources: rows.map((r) => {
      const out = { ...r };
      for (const src of SOURCES) {
        const x = st.find((y) => y.spec_id === r.spec_id && y.source === src) || {};
        out[src] = { url: x.url || null, url_locked: !!x.url_locked, item_count: x.item_count || 0, fetched_at: x.fetched_at || null, error: x.error || null,
          auto: src === 'wowtbc' ? `https://wowtbc.gg/warcraftforever/bis-list/${wowtbcSlug(r.class_name, r.spec_name)}/` : autoUrls('wowhead', { class_name: r.class_name, name: r.spec_name })[0] || '' };
      }
      return out;
    }),
  };
};

module.exports = { refreshHours, REFRESH_DEFAULT, parseJournalRaid, syncForeverJournal, syncWowtbcLoot,  start, syncGameData, syncBis, linkBosses, setSpecUrl, status, defaultSource, parseWowhead, parseWowtbc, tierOf, SOURCES };
