'use strict';
// Loot: each raid's loot rules (DKP, rolls, soft reserve then rolls, or loot council), soft reserves, the loot
// council (members approved to decide loot, who also see everyone's upgrades), and loot history from the addon.
const { db, all, get, run, tx, getSettings } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS soft_reserves (
  raid_id INTEGER NOT NULL REFERENCES raids(id) ON DELETE CASCADE,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (raid_id, character_id, item_id)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS loot_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  raid_id INTEGER REFERENCES raids(id) ON DELETE SET NULL,
  character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  item_id INTEGER NOT NULL,
  mode TEXT NOT NULL,
  note TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
)`);

const MODES = ['dkp', 'roll', 'softres', 'council'];
const LABEL = { dkp: 'DKP bidding', roll: 'Rolls: main spec over off spec', softres: 'Soft reserve, then rolls', council: 'Loot council' };

function councilIds() {
  try { return JSON.parse(getSettings().loot_council || '[]').map(Number).filter(Boolean); } catch { return []; }
}
const isCouncil = (userId) => !!userId && councilIds().includes(Number(userId));
function councilNames() {
  const ids = councilIds();
  if (!ids.length) return [];
  return all(`SELECT name, surname FROM characters WHERE user_id IN (${ids.map(() => '?').join(',')})`, ...ids).map((c) => `${c.name}${c.surname ? ` ${c.surname}` : ''}`);
}

const defaults = () => {
  const s = getSettings();
  return { mode: MODES.includes(s.loot_default) ? s.loot_default : 'roll', sr_count: Math.min(5, Math.max(1, Number(s.sr_default) || 1)) };
};
// the raid's rules: its own choice or the guild default (DKP falls back to rolls when DKP is off)
function modeFor(raid) {
  let m = raid.loot_mode || defaults().mode;
  if (m === 'dkp' && !require('./dkp').config().enabled) m = 'roll';
  return m;
}
const srCountFor = (raid) => raid.sr_count || defaults().sr_count;

function rulesText(mode, raid) {
  if (mode === 'dkp') {
    const b = require('./dkp').config().bidding;
    return [`Bid DKP in the addon's bid window or by whispering the loot master \`!bid <points>\`.`, b.mode === 'second_price' ? 'Highest bid wins and pays the second-highest bid plus the increment.' : b.mode === 'static' ? 'Items have set prices; the highest balance wins.' : 'Highest bid wins and pays what they bid.', 'Main spec before off spec.'];
  }
  if (mode === 'softres') {
    const n = srCountFor(raid);
    return [`Soft reserve ${n} item${n === 1 ? '' : 's'} before the raid (on the site, or the Soft reserve button in Discord).`, 'A reserved item is rolled for only by the players who reserved it; if just one did, it\'s theirs.',
      ...(raid?.sr_locked ? ['Soft reserves are locked: ask a raid leader to change one.'] : []),
      'Everything else: `/roll` for main spec, `/roll 99` for off spec.'];
  }
  if (mode === 'council') return ['In the addon\'s loot window, say Need (main spec), Greed (off spec) or Pass.', 'The loot council decides, looking at upgrades, attendance and recent loot.'];
  return ['`/roll` for main spec, `/roll 99` for off spec.', 'The highest main-spec roll wins; off-spec rolls count only if nobody needs it.'];
}

// soft reserves are open until the raid starts (or is locked)
// members can change their own reserves until the raid starts, unless a raid manager has locked them
const srOpen = (raid) => raid.status === 'open' && Date.parse(raid.starts_at) > Date.now() && !raid.sr_locked;
function reserves(raidId) {
  return all(`SELECT r.character_id, r.item_id, c.name, c.surname, c.class_id, c.user_id, i.name AS item_name, i.quality FROM soft_reserves r
    JOIN characters c ON c.id = r.character_id LEFT JOIN wow_items i ON i.id = r.item_id WHERE r.raid_id = ? ORDER BY i.name, c.name`, raidId)
    .map((x) => ({ ...x, full_name: `${x.name}${x.surname ? ` ${x.surname}` : ''}` }));
}
// the same, with each tier piece reserve marked with its token (token_id, token_name), and token reserves marked token: true
function reservesFull(raid) {
  const tt = require('./tiertokens');
  const pm = piecesFor(raid);
  return reserves(raid.id).map((x) => {
    const t = pm.get(x.item_id);
    return t ? { ...x, token_id: t.id, token_name: t.name } : tt.isToken(x.item_id) ? { ...x, token: true, item_name: x.item_name || tt.token(x.item_id).name } : x;
  });
}
// who has an item reserved, counting tier pieces towards their token: [{ character_id, full_name, via }] (via = the piece's name)
function reservedFor(raid, itemId, list = reservesFull(raid)) {
  const id = Number(itemId);
  return list.filter((x) => x.item_id === id || x.token_id === id).map((x) => ({ character_id: x.character_id, full_name: x.full_name, class_id: x.class_id, via: x.item_id === id ? null : x.item_name }));
}
// the loot a raid's soft reserves can pick from: its instance's drops, plus the tier tokens its bosses drop.
// Tier pieces carry token_id/token_name (the token they come from); tokens carry the pieces they turn into.
function raidLoot(raid) {
  if (!raid.instance_id) return [];
  const tt = require('./tiertokens');
  tt.ensureItems();
  const rows = all(`SELECT DISTINCT d.item_id AS id, i.name, i.quality, i.icon, i.classes, b.name AS boss, b.npc_id FROM bosses b JOIN item_drops d ON d.npc_id = b.npc_id JOIN wow_items i ON i.id = d.item_id
    WHERE b.instance_id = ? AND COALESCE(i.quality, 0) >= 3 ORDER BY b.sort, b.id, i.name`, raid.instance_id);
  // classes each item is on a BiS list for (either source), so pickers can start from what's worth reserving
  const bisOf = new Map();
  if (rows.length) {
    for (const x of all(`SELECT DISTINCT r.item_id, s.class_id FROM bis_ranks r JOIN specs s ON s.id = r.spec_id WHERE r.item_id IN (${rows.map(() => '?').join(',')})`, ...rows.map((r) => r.id))) {
      if (!bisOf.has(x.item_id)) bisOf.set(x.item_id, []);
      bisOf.get(x.item_id).push(x.class_id);
    }
  }
  const out = []; const seen = new Set();
  for (const npc of [...new Set(rows.map((r) => r.npc_id))]) {
    const items = rows.filter((r) => r.npc_id === npc);
    const pieces = tt.forNpc(npc);
    for (const r of items) {
      if (seen.has(r.id) || tt.isToken(r.id)) continue; // a token listed as a drop is added below, as a token
      seen.add(r.id);
      const t = pieces.get(r.id);
      const { npc_id, classes, ...it } = r;
      // a tier piece is for one class; its class is in piece_classes
      const bis_classes = bisOf.get(r.id) || [];
      out.push(t ? { ...it, bis_classes, token_id: t.id, token_name: t.name, piece_classes: String(classes || '').split(',').map(Number).map(tt.siteClass).filter(Boolean) } : { ...it, bis_classes });
    }
    // tokens a source lists as drops of this boss, even without its class pieces in our data
    const listed = items.filter((r) => tt.isToken(r.id)).map((r) => tt.token(r.id)).filter((t) => !tt.tokensFor(pieces).some((x) => x.id === t.id));
    for (const t of [...tt.tokensFor(pieces), ...listed.map((t) => ({ ...t, pieces: [] }))]) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      // a token is BiS for a class when the piece it turns into for that class is
      const bis_classes = [...new Set(t.pieces.flatMap((p) => (bisOf.get(p) || []).filter((c) => t.classes.includes(c)
        && String(rows.find((r) => r.id === p)?.classes || '').split(',').map(Number).map(tt.siteClass).includes(c))))];
      out.push({ id: t.id, name: t.name, quality: 4, icon: t.icon, bis_classes, boss: items[0].boss, token: true, classes: t.classes, pieces: t.pieces.map((p) => ({ id: p, name: (rows.find((r) => r.id === p) || {}).name })) });
    }
  }
  return out;
}
// piece id -> its token, for a raid's instance
const piecesFor = (raid) => (raid.instance_id ? require('./tiertokens').forInstance(raid.instance_id) : new Map());
// sets one character's reserves for a raid (replacing theirs); the character must be signed up
function setReserves(raid, characterId, itemIds, { force = false } = {}) {
  if (modeFor(raid) !== 'softres') throw Object.assign(new Error("This raid doesn't use soft reserves."), { status: 400 });
  if (!force && !srOpen(raid)) throw Object.assign(new Error('Soft reserves are closed: the raid has started or is locked.'), { status: 409 });
  if (!get("SELECT 1 FROM signups WHERE raid_id = ? AND character_id = ? AND status != 'absent'", raid.id, characterId)) throw Object.assign(new Error('Sign up with that character first.'), { status: 400 });
  const n = srCountFor(raid);
  const allowed = new Set(raidLoot(raid).map((i) => i.id));
  const ids = [...new Set((itemIds || []).map(Number).filter((id) => allowed.has(id)))];
  if (ids.length > n) throw Object.assign(new Error(`You can reserve ${n} item${n === 1 ? '' : 's'}.`), { status: 400 });
  const c = require('./tiertokens').clash(ids, piecesFor(raid));
  if (c) throw Object.assign(new Error(`${c.piece?.name || 'That piece'} comes from ${c.token.name}: reserve one or the other, not both.`), { status: 400 });
  tx(() => {
    run('DELETE FROM soft_reserves WHERE raid_id = ? AND character_id = ?', raid.id, characterId);
    for (const id of ids) run('INSERT INTO soft_reserves (raid_id, character_id, item_id) VALUES (?,?,?)', raid.id, characterId, id);
  });
  return ids;
}

// what the raid page and the Discord post show
function forRaid(raid) {
  const mode = modeFor(raid);
  return {
    mode, label: LABEL[mode], rules: rulesText(mode, raid), own: !!raid.loot_mode,
    sr_count: mode === 'softres' ? srCountFor(raid) : null, sr_open: mode === 'softres' ? srOpen(raid) : null, sr_locked: mode === 'softres' ? !!raid.sr_locked : null,
    reserves: mode === 'softres' ? reservesFull(raid) : [],
    // character id -> how many they've reserved, for the shirt icons
    sr_done: mode === 'softres' ? Object.fromEntries(all('SELECT character_id, COUNT(*) AS n FROM soft_reserves WHERE raid_id = ? GROUP BY character_id', raid.id).map((x) => [x.character_id, x.n])) : null,
  };
}

// loot handed out in game (rolls, soft reserve, council), from the addon's upload
function importLoot(events, { raid_id = null } = {}) {
  let rows = 0;
  const { findCharacter } = require('./dkp');
  for (const e of events) {
    const name = e.names[0];
    if (!name || !e.item_id) continue;
    const r = run(`INSERT OR IGNORE INTO loot_history (uid, raid_id, character_id, name, item_id, mode, note, at) VALUES (?,?,?,?,?,?,?,?)`,
      `a-${e.uid}`, raid_id, findCharacter(name), name, e.item_id, e.reason, e.note || null, e.at ? new Date(e.at * 1000).toISOString() : new Date().toISOString());
    rows += r.changes;
  }
  return rows;
}
function history(raidId) {
  return all(`SELECT h.*, i.name AS item_name, i.quality FROM loot_history h LEFT JOIN wow_items i ON i.id = h.item_id WHERE h.raid_id = ? ORDER BY h.at`, raidId);
}

module.exports = { MODES, LABEL, councilIds, isCouncil, councilNames, defaults, modeFor, srCountFor, rulesText, srOpen, reserves, reservesFull, reservedFor, piecesFor, raidLoot, setReserves, forRaid, importLoot, history };
