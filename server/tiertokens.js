'use strict';
// Tier tokens. WoW: Forever bosses drop "Corrupted" tokens rather than finished tier pieces, and each token is shared by
// three classes. The loot data (WoWSims, wowtbc.gg) lists the finished pieces under the boss instead, so the site works
// out which token each piece comes from: same slot, and the piece's class is in the token's group. A token then counts
// as a drop of every boss whose loot holds pieces it turns into.
//
// For soft reserves a member picks either the token or one of its pieces, not both, and when the token drops everyone who
// reserved it or one of its pieces is in the roll.
const { all, run, get } = require('./db');

// class ids as the game (and the sim data's classAllowlist) number them; the site's classes table numbers them
// differently, so anything handed to the site or Discord goes through siteClass()
const GROUPS = [
  ['Warden', [3, 8, 11]], // Hunter, Mage, Druid
  ['Sentinel', [2, 4, 5]], // Paladin, Rogue, Priest
  ['Harbinger', [1, 7, 9]], // Warrior, Shaman, Warlock
];
const SITE_CLASS = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 7: 6, 8: 7, 9: 8, 11: 9 }; // game class id -> site class id
const siteClass = (id) => SITE_CLASS[id] || null;
// item type (as in the sim data) -> token name, icon, and the item id of its Warden token (Sentinel +1, Harbinger +2)
const SLOTS = {
  5: ['Chestguard', 279024, 'inv_chest_chain_03'],
  3: ['Pauldrons', 279028, 'inv_shoulder_22'],
  1: ['Helm', 279031, 'inv_helmet_24'],
  7: ['Gloves', 279034, 'inv_gauntlets_19'],
  9: ['Leggings', 279037, 'inv_pants_08'],
  10: ['Boots', 279040, 'inv_boots_plate_04'],
};
const TOKENS = Object.entries(SLOTS).flatMap(([type, [slot, base, icon]]) => GROUPS.map(([group, classes], k) => ({
  id: base + k, name: `Corrupted ${slot} of the ${group}`, type: Number(type), group, gameClasses: classes, classes: classes.map(siteClass), icon,
})));
const byId = new Map(TOKENS.map((t) => [t.id, t]));
const isToken = (id) => byId.has(Number(id));
const token = (id) => byId.get(Number(id)) || null;

// the tokens' own item rows, so names and icons show everywhere items do (the sim data doesn't have them)
function ensureItems() {
  for (const t of TOKENS) run('INSERT OR IGNORE INTO wow_items (id, name, quality, icon, type) VALUES (?,?,4,?,0)', t.id, t.name, t.icon);
}

const classesOf = (it) => String(it.classes || '').split(',').map(Number).filter(Boolean);
// a boss's drops -> Map(piece id -> token). A piece counts when it's an epic set piece for one class in a token slot, and
// the boss drops that slot's set pieces for at least three classes (so a stray set item isn't taken for tier).
function piecesIn(drops) {
  const out = new Map();
  const bySlot = new Map();
  for (const it of drops) {
    const cls = classesOf(it);
    if (!SLOTS[it.type] || !it.set_name || cls.length !== 1 || (it.quality ?? 0) < 4) continue;
    if (!bySlot.has(it.type)) bySlot.set(it.type, []);
    bySlot.get(it.type).push({ it, cls: cls[0] });
  }
  for (const [type, list] of bySlot) {
    if (new Set(list.map((x) => x.cls)).size < 3) continue;
    for (const { it, cls } of list) {
      const t = TOKENS.find((x) => x.type === type && x.gameClasses.includes(cls));
      if (t) out.set(it.id, t);
    }
  }
  return out;
}
// every boss npc of an instance -> its pieces (npc id -> Map)
function forNpc(npcId) {
  return piecesIn(all('SELECT i.* FROM item_drops d JOIN wow_items i ON i.id = d.item_id WHERE d.npc_id = ? GROUP BY i.id', npcId));
}
// the tokens a boss drops, each with the pieces it turns into
function tokensFor(pieces) {
  const m = new Map();
  for (const [pid, t] of pieces) { if (!m.has(t.id)) m.set(t.id, { ...t, pieces: [] }); m.get(t.id).pieces.push(pid); }
  return [...m.values()];
}
// piece id -> token, across a raid instance's bosses
function forInstance(instanceId) {
  const out = new Map();
  for (const b of all('SELECT npc_id FROM bosses WHERE instance_id = ? AND npc_id > 0', instanceId)) for (const [k, v] of forNpc(b.npc_id)) out.set(k, v);
  return out;
}

// soft reserves: a piece and its own token can't both be picked; returns the clash or null
function clash(itemIds, pieceMap) {
  const ids = new Set(itemIds.map(Number));
  for (const id of ids) {
    const t = pieceMap.get(id);
    if (t && ids.has(t.id)) return { token: t, piece: get('SELECT id, name FROM wow_items WHERE id = ?', id) };
  }
  return null;
}

module.exports = { TOKENS, GROUPS, siteClass, isToken, token, ensureItems, piecesIn, forNpc, tokensFor, forInstance, clash };
