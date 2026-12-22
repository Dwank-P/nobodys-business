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
    return [`Soft reserve ${n} item${n === 1 ? '' : 's'} before the raid (on the site, or the Soft reserve button in Discord).`, 'A reserved item is rolled for only by the players who reserved it; if just one did, it\'s theirs.', 'Everything else: `/roll` for main spec, `/roll 99` for off spec.'];
  }
  if (mode === 'council') return ['In the addon\'s loot window, say Need (main spec), Greed (off spec) or Pass.', 'The loot council decides, looking at upgrades, attendance and recent loot.'];
  return ['`/roll` for main spec, `/roll 99` for off spec.', 'The highest main-spec roll wins; off-spec rolls count only if nobody needs it.'];
}

// soft reserves are open until the raid starts (or is locked)
const srOpen = (raid) => raid.status === 'open' && Date.parse(raid.starts_at) > Date.now();
function reserves(raidId) {
  return all(`SELECT r.character_id, r.item_id, c.name, c.surname, c.class_id, c.user_id, i.name AS item_name, i.quality FROM soft_reserves r
    JOIN characters c ON c.id = r.character_id LEFT JOIN wow_items i ON i.id = r.item_id WHERE r.raid_id = ? ORDER BY i.name, c.name`, raidId)
    .map((x) => ({ ...x, full_name: `${x.name}${x.surname ? ` ${x.surname}` : ''}` }));
}
// the loot a raid's soft reserves can pick from: its instance's drops
function raidLoot(raid) {
  if (!raid.instance_id) return [];
  return all(`SELECT DISTINCT d.item_id AS id, i.name, i.quality, b.name AS boss FROM bosses b JOIN item_drops d ON d.npc_id = b.npc_id JOIN wow_items i ON i.id = d.item_id
    WHERE b.instance_id = ? AND COALESCE(i.quality, 0) >= 3 ORDER BY b.sort, b.id, i.name`, raid.instance_id);
}
// sets one character's reserves for a raid (replacing theirs); the character must be signed up
function setReserves(raid, characterId, itemIds, { force = false } = {}) {
  if (modeFor(raid) !== 'softres') throw Object.assign(new Error("This raid doesn't use soft reserves."), { status: 400 });
  if (!force && !srOpen(raid)) throw Object.assign(new Error('Soft reserves are closed: the raid has started or is locked.'), { status: 409 });
  if (!get("SELECT 1 FROM signups WHERE raid_id = ? AND character_id = ? AND status != 'absent'", raid.id, characterId)) throw Object.assign(new Error('Sign up with that character first.'), { status: 400 });
  const n = srCountFor(raid);
  const allowed = new Set(raidLoot(raid).map((i) => i.id));
  const ids = [...new Set((itemIds || []).map(Number).filter((id) => allowed.has(id)))];
  if (ids.length > n) throw Object.assign(new Error(`You can reserve ${n} item${n === 1 ? '' : 's'}.`), { status: 400 });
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
    sr_count: mode === 'softres' ? srCountFor(raid) : null, sr_open: mode === 'softres' ? srOpen(raid) : null,
    reserves: mode === 'softres' ? reserves(raid.id) : [],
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

module.exports = { MODES, LABEL, councilIds, isCouncil, councilNames, defaults, modeFor, srCountFor, rulesText, srOpen, reserves, raidLoot, setReserves, forRaid, importLoot, history };
