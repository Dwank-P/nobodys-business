'use strict';
// Builds a WoWSims Forever "gear only" link from a character's armory equipment, so a player can open the sim
// with their real gear in one click. Format mirrors the sim's own share links: an IndividualSimSettings protobuf,
// deflated (zlib) and base64-encoded in the URL hash, with ?i=g so only the Gear category is loaded.
const zlib = require('node:zlib');

const PROTO_VERSION = 4; // ProtoVersion.current_version_number in wowsims/forever proto/common.proto
// Armory slot names → ItemSlot order used by EquipmentSpec.items
const SLOTS = ['HEAD', 'NECK', 'SHOULDER', 'BACK', 'CHEST', 'WRIST', 'HANDS', 'WAIST', 'LEGS', 'FEET',
  'FINGER_1', 'FINGER_2', 'TRINKET_1', 'TRINKET_2', 'MAIN_HAND', 'OFF_HAND', 'RANGED'];
const PERMANENT_ENCHANT_SLOT = 0;

// --- minimal protobuf writer ---
function varint(n) {
  const out = [];
  let v = BigInt(n);
  if (v < 0n) v += 1n << 64n;
  do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v);
  return Buffer.from(out);
}
const field = (num, wire) => varint((num << 3) | wire);
const intField = (num, v) => (v ? Buffer.concat([field(num, 0), varint(v)]) : Buffer.alloc(0));
const msgField = (num, buf) => Buffer.concat([field(num, 2), varint(buf.length), buf]);

// equipped: Blizzard Profile API equipment.equipped_items
function gearFromArmory(equipped) {
  const bySlot = new Map((equipped || []).map((it) => [it.slot?.type, it]));
  const items = SLOTS.map((slot) => {
    const it = bySlot.get(slot);
    if (!it) return { id: 0 };
    const ench = (it.enchantments || []).find((e) => (e.enchantment_slot?.id ?? PERMANENT_ENCHANT_SLOT) === PERMANENT_ENCHANT_SLOT)?.enchantment_id;
    return { id: it.item?.id || 0, enchant: ench || 0 };
  });
  return items;
}

const strField = (num, s) => (s ? msgField(num, Buffer.from(s, 'utf8')) : Buffer.alloc(0));

// ---------- Talents ----------
// WoWSims' talent trees (ui/sim/talents/trees/<class>.json) list each tree's talents in talent-string order,
// and give each one's Blizzard talent id as definitionId, so the armory's talents map straight across.
const TREES_URL = (cls) => `https://raw.githubusercontent.com/wowsims/forever/master/ui/sim/talents/trees/${cls}.json`;
const treeCache = new Map(); // class -> { at, trees }
async function talentTrees(className) {
  const cls = String(className || '').toLowerCase().replace(/[^a-z]/g, '');
  const hit = treeCache.get(cls);
  if (hit && Date.now() - hit.at < 12 * 3600e3) return hit.trees;
  try {
    const res = await fetch(TREES_URL(cls), { signal: AbortSignal.timeout(15e3) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const trees = await res.json();
    treeCache.set(cls, { at: Date.now(), trees });
    return trees;
  } catch (e) {
    if (hit) return hit.trees; // keep using the last copy if GitHub is unreachable
    throw new Error(`Couldn't load the sim's ${className} talent trees (${e.message}).`);
  }
}

// armorySpecs: the armory's /specializations response. Returns { string, points } in Wowhead format.
function talentsString(trees, armorySpecs) {
  const groups = armorySpecs?.specialization_groups;
  const active = Array.isArray(groups) && groups.length ? (groups.find((g) => g.is_active) || groups[0]) : armorySpecs;
  const picked = [];
  for (const sp of active?.specializations || []) {
    for (const t of sp.talents || []) {
      picked.push({ id: t.talent?.id ?? t.id, spell: t.spell_tooltip?.spell?.id, name: (t.spell_tooltip?.spell?.name || t.talent?.name || '').toLowerCase(), rank: Number(t.talent_rank ?? t.rank ?? 1) });
    }
  }
  let points = 0;
  const parts = trees.map((tree) => {
    const digits = tree.talents.map((tal) => {
      const m = picked.find((p) => p.id === tal.definitionId) || picked.find((p) => p.spell && p.spell === tal.spellId)
        || picked.find((p) => p.name && p.name === String(tal.fancyName).toLowerCase());
      const r = m ? Math.min(Math.max(m.rank, 0), tal.maxPoints || 5) : 0;
      points += r;
      return String(r);
    });
    return digits.join('').replace(/0+$/, '');
  });
  return { string: parts.join('-').replace(/-+$/, ''), points };
}

function encodeGearLink(items, talents = '') {
  const itemSpecs = items.map((i) => msgField(1, Buffer.concat([intField(1, i.id), intField(3, i.enchant)])));
  const equipment = Buffer.concat(itemSpecs);
  const player = Buffer.concat([msgField(3, equipment), strField(39, talents), intField(54, PROTO_VERSION)]);
  const settings = Buffer.concat([msgField(3, player), intField(15, PROTO_VERSION)]);
  return zlib.deflateSync(settings).toString('base64');
}

module.exports = { gearFromArmory, encodeGearLink, talentTrees, talentsString, SLOTS };
